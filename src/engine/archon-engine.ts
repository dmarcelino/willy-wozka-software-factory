import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Archon, type ArchonPlace, type RunningArchon } from '../archon.ts';
import { readRunSettings, type RunSettings } from '../config/machine.ts';
import type { Author } from '../git.ts';
import { GitHub } from '../github/api.ts';
import { credentialStore } from '../credentials/store.ts';
import { storedTokens } from '../github/token.ts';
import { approvedOnBase, NotApproved } from '../guard/guard.ts';
import { codexProgram, writeAgents } from '../layout.ts';
import { reposOf, type RunRepo, writeRunGit } from '../run-git.ts';
import { checkAppOf, type HostStepOptions, noticePause } from '../host-steps/host-steps.ts';
import { removeProjects } from './projects.ts';
import { codexReasonIn } from '../sandbox/codex-talk.ts';
import { SandboxLocks } from '../sandbox/locks.ts';
import { duringRun, duringTriage, TicketBusy, triageCopyOf, type Triage, type TriageWish } from '../sandbox/ticket-sandbox.ts';
import { admitRun } from '../state/admission.ts';
import { eventIn } from '../state/events.ts';
import { askCancel, endRun, latestRun, type Outcome, type Reason, type RunRecord, runningRuns, runOf, setEngineId } from '../state/runs.ts';
import type { Ref } from '../state/tickets.ts';
import { findWorktree } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { Clone, fetchBase } from '../worktree/clone.ts';
import { PlaceRefused, placesOf } from '../worktree/gitmodules.ts';
import type { Submodule } from '../worktree/worktrees.ts';
import { writeRepos } from '../work/input.ts';
import { instructionsFor } from '../wozka-md/files.ts';
import { checkRepos, SubmodulesRefused } from '../work/submodules.ts';
import { type CancelResult, type Engine, EngineRefused, type StartRequest, type StartResult, TRIAGE_WORKFLOW, type TriagePlace } from './engine.ts';
import { checkWorkflow, lookedUpDefault, type RepoFile, WorkflowRefused, writeSource } from './workflows.ts';

// The engine on Archon: docs/engine.md. The only file that starts, cancels and reads Archon's runs of tickets. A run
// is held in the foreground by the process that started it, with the ticket's `active` lock, from its admission until
// its outcome is recorded.

/** How long a run may take. */
export const TIME_LIMIT_MS = 4 * 60 * 60_000;
/** How often the process that holds a run looks for a cancel and for Archon's id of the run. */
const POLL_MS = 2_000;
/** How long Archon gets to end a run after SIGINT, before it is killed. */
const GRACE_MS = 60_000;
/** A folder for a source that was never admitted, left by a process that was killed. */
const UNUSED_SOURCE_MS = 60 * 60_000;

/**
 * What each run changes in Archon's own settings. By default Archon sleeps within a run until a limit of the Claude plan
 * resets. An agent step ends the run before that; where it does not know what Claude Code said, the run then fails. A step
 * without a `provider` runs Claude Code, as `checkWorkflow` takes it: with two agents packed, Archon has no default.
 */
export const RUN_CONFIG = 'assistant: claude\nworkflows:\n  autoResumeOnQuotaReset: false\n';

/** The statuses of a run that the pinned Archon has. Any other makes the run failed: docs/engine.md. */
export const ARCHON_STATUSES = ['pending', 'running', 'completed', 'failed', 'cancelled', 'paused'] as const;

/** How the engine ended a run, when it did. */
export type Ending = 'cancel' | 'stopped' | 'time-limit' | 'usage-limit';

export interface ArchonEngineOptions extends HostStepOptions {
  /** Archon of the active release, with the factory's data. Author, git-lfs and sbx are added for each run. */
  archon: Omit<ArchonPlace, 'author' | 'gitLfs' | 'sbx' | 'runGit'>;
  /** The developer's sbx, which the program in the place of Claude Code uses. */
  sbx?: string | undefined;
  /**
   * Whether a run may start that can push to this repo, by what its CI gives to code that nobody read: src/ci/gates.ts, which says why not.
   * Asked for the submodules that the ticket can change, as only the start of a run finds out which those are.
   */
  ciAllowsRepo: (repo: string) => boolean;
  /** Lines for the developer that change nothing, such as files of the `workflows` folder that are not used. */
  warn?: ((line: string) => void) | undefined;
  /**
   * Whether the engine raises a signal again once its last run has ended, which ends the process with it. False for an
   * owner that ends on the signal itself, such as `wozka watch`. True by default.
   */
  raiseAgain?: boolean | undefined;
  /** Only tests set these lower. */
  timeLimitMs?: number | undefined;
  pollMs?: number | undefined;
  graceMs?: number | undefined;
}

interface Held {
  code: number | null;
  output: string;
  ending: Ending | undefined;
  engineId: string | undefined;
  status: string | undefined;
}

type Ended = { outcome: Outcome; reason?: Reason | undefined; error?: Error | undefined };

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export class ArchonEngine implements Engine {
  /** The runs this process holds, each with the function that ends it. */
  private readonly holding = new Map<number, (why: Ending) => void>();
  /** Admitted runs of this process that have not been recorded as ended. */
  private admitted = 0;
  private stopping: NodeJS.Signals | undefined;
  private readonly onSignal = (signal: NodeJS.Signals) => {
    if (this.stopping !== undefined) return;
    this.stopping = signal;
    for (const stop of this.holding.values()) stop('stopped');
  };

  constructor(private readonly options: ArchonEngineOptions) {}

  async start(request: StartRequest): Promise<StartResult> {
    const { event: eventId, workflow } = request;
    const { store, layout } = this.options;
    const wanted = request.triage ?? request.wish!;
    const repos = wanted.repo === undefined ? wanted.repos : [wanted.repo];
    const event = store.transaction(db => eventIn(db, eventId));
    if (event === undefined) throw new EngineRefused('event', `There is no event ${eventId}, so no run was started.`);
    const ticket = event.ticket;
    if (this.stopping !== undefined) throw new EngineRefused('stopping', STOPPING);

    let settings: RunSettings;
    try {
      settings = readRunSettings(layout.config);
    } catch (error) {
      throw new EngineRefused('config', (error as Error).message);
    }
    await this.cleanUp();
    await this.assertNoUpdate();
    if (await isActive(layout, ticket)) throw new EngineRefused('active', new TicketBusy(ticket).message);
    // A pull request that was handed over is worked on alone, in the one worktree of its branch.
    const alone = repos.length !== 1 || request.wish?.follow !== undefined || request.wish?.branch !== undefined;
    let submodules: Submodule[] = [];
    try {
      if (!alone) submodules = await checkRepos(this.options, request.triage === undefined ? ticket : undefined, repos[0]!);
      else for (const repo of repos) await new GitHub({ repo, tokens: this.options.tokens ?? storedTokens(credentialStore(layout)), signal: this.options.signal, address: this.options.address }).checkToken();
      for (const { repo, readOnly } of submodules) {
        if (readOnly || this.options.ciAllowsRepo(repo)) continue;
        throw new SubmodulesRefused(`Tickets of ${repos[0]!} can push to ${repo}, and \`wozka watch\` starts no run there because of what its CI gives to code that nobody read. It says more about that in a line of its own. Nothing was started.`);
      }
      // What a run posts there needs the app of the owner, when there is one: docs/github-app.md.
      for (const repo of [...repos, ...submodules.filter(({ readOnly }) => !readOnly).map(({ repo }) => repo)]) await checkAppOf(this.options, repo);
    } catch (error) {
      throw new EngineRefused(error instanceof SubmodulesRefused ? 'submodules' : 'token', (error as Error).message);
    }
    // A triage reads the base branch it names, or the default one: it has no worktree.
    const base = request.triage !== undefined ? request.triage.base : (findWorktree(store, ticket)?.base ?? request.wish.base);
    const files: RepoFile[][] = [];
    for (const repo of repos) {
      const found = await this.repoFiles(ticket, repo, base);
      files.push(found.files);
      // A ticket with a worktree has its places recorded.
      if (submodules.length > 0 && (request.triage !== undefined || findWorktree(store, ticket) === undefined)) await this.assertPlaces(repo, found.commit, submodules);
    }
    // Of several repos, none's workflows: what one repo's `.archon/` holds is approved for that repo only.
    const { source, codexStep } = this.writeSource(workflow, files.length === 1 ? files[0] : []);
    const runsCodex = codexStep !== undefined;
    if (runsCodex) {
      try {
        if (settings.codex === undefined) throw new Error(`${codexStep} is for Codex, and your machine configuration has no key \`codex\`. Nothing was started. To let Codex work, with what your ChatGPT plan or your API key pays: wozka config set codex chatgpt, or api-key`);
        this.assertModels(codexStep, files.flat());
        // An update is carried out by the release before it, which can be one that did not know Codex.
        if (!existsSync(codexProgram(layout))) writeAgents(layout);
        await this.options.driver.assertReady(settings.codex);
      } catch (error) {
        rmSync(source, { recursive: true, force: true });
        throw new EngineRefused('config', (error as Error).message);
      }
    }

    let run: number | undefined;
    let ended: Ended | undefined;
    let within: ((db: Database) => void) | undefined;
    const hooks = {
      begin: () => {
        // Within the lock: an update that began meanwhile has its journal by now.
        if (existsSync(layout.journal)) throw new EngineRefused('update', UPDATE);
        // Asked to stop meanwhile: the event stays new for the next start.
        if (this.stopping !== undefined) throw new EngineRefused('stopping', STOPPING);
        const admission = admitRun(store, eventId, settings.limits, { workflow, parallel: settings.parallel, budget: settings.budget, continues: request.continues, covers: request.covers });
        if (!admission.admitted) throw new NotAdmitted(admission);
        run = admission.run;
        this.admit();
        request.admitted?.(run);
        try {
          renameSync(source, this.folderOf(run));
        } catch (error) {
          endRun(store, run, 'failed');
          throw error;
        }
      },
      end: (result: { error?: Error | undefined }) => {
        // A throw of `duringRun` wins over how Archon ended: the check after the run did not pass.
        ended = result.error === undefined ? (ended ?? { outcome: 'failed' }) : endedBy(result.error);
        endRun(store, run!, ended.outcome, ended.reason, ended.outcome === 'succeeded' ? within : undefined);
      },
    };
    try {
      if (request.triage === undefined) {
        const { prepare } = request;
        await duringRun(this.options, ticket, { ...request.wish, codex: runsCodex, ...(submodules.length > 0 && { submodules }) }, async worktree => {
          // The sandbox is stopped here: `openTicket` leaves it so.
          await prepare?.(worktree);
          await writeRepos(this.options, ticket, worktree.folder);
          // Each agent step writes them again. Here they are read to say what was left out, once per run.
          this.sayLeftOut(ticket, (await instructionsFor(this.options, ticket)).notes);
          ended = await this.runIn(run!, worktree.folder, workflow, settings.author, reposOf(this.options, ticket), runsCodex);
        }, hooks);
      } else {
        const { prepare, answered } = request.triage;
        const read: TriageWish = request.triage.repo === undefined ? { repos } : { repo: request.triage.repo, base, submodules };
        const placeOf = (triage: Triage): TriagePlace => ({ ...triage, source: this.folderOf(run!) });
        // A copy for an older base commit is replaced by one in another folder: Archon's project of the old one goes.
        const earlier = triageCopyOf(this.options, ticket);
        await duringTriage(this.options, ticket, read, prepare && (triage => prepare(placeOf(triage))), async triage => {
          this.sayLeftOut(ticket, triage.leftOut);
          // A folder left there takes room and does nothing: it is said, and the triage goes on.
          if (earlier !== undefined && earlier !== triage.folder) {
            await this.forget([earlier]).catch((error: Error) => this.options.warn?.(`Archon's folder of an earlier triage copy of ticket ${ticket.key} of ${ticket.tracker} could not be removed: ${error.message.split('\n')[0]}`));
          }
          ended = await this.runIn(run!, triage.folder, workflow, settings.author);
        }, {
          ...hooks,
          stopped: async triage => {
            if (ended?.outcome !== 'succeeded' || answered === undefined) return;
            try {
              within = await answered(placeOf(triage), run!);
            } catch (error) {
              ended = { outcome: 'failed', error: error as Error };
            }
          },
        });
      }
    } catch (error) {
      if (run === undefined) {
        rmSync(source, { recursive: true, force: true });
        if (error instanceof NotAdmitted) return await this.notAdmitted(error.admission);
        if (error instanceof TicketBusy) throw new EngineRefused('active', error.message);
        throw error;
      }
      // Recorded by `end`, unless the record itself failed: then the next start finds it left behind.
    } finally {
      if (run !== undefined) {
        rmSync(this.folderOf(run), { recursive: true, force: true });
        this.release();
      }
    }
    return { started: true, run: runOf(store, run!)!, error: ended?.error };
  }

  async cancel(ticket: Ref): Promise<CancelResult> {
    const { store, layout } = this.options;
    const asked = askCancel(store, ticket);
    if (asked === undefined) return { cancelled: false };
    this.holding.get(asked.id)?.('cancel');
    // The holder records the end while it still holds the lock, so a lock that is gone with the run still running
    // means that the holder was killed.
    while (runOf(store, asked.id)?.state === 'running') {
      if (!this.holding.has(asked.id) && !(await isActive(layout, ticket)) && runOf(store, asked.id)?.state === 'running') {
        await this.endLeftBehind(asked);
        break;
      }
      await Bun.sleep(Math.min(this.pollMs, 500));
    }
    return { cancelled: true, run: runOf(store, asked.id)! };
  }

  /**
   * Ends the runs this process holds as a signal would, and refuses every start from now on. For an owner that handles
   * the signal itself and passed `raiseAgain: false`.
   */
  stop(): void {
    this.onSignal('SIGINT');
  }

  async forget(folders: readonly string[]): Promise<string[]> {
    return await removeProjects(this.archon(undefined), this.options.archon.home, folders);
  }

  status(ticket: Ref): RunRecord | undefined {
    return latestRun(this.options.store, ticket);
  }

  /** Ends the runs that are recorded as running but that no process holds, and records them as interrupted. */
  async cleanUp(): Promise<RunRecord[]> {
    const { store, layout } = this.options;
    const ended: RunRecord[] = [];
    for (const run of runningRuns(store)) {
      if (this.holding.has(run.id) || (await isActive(layout, run.ticket))) continue;
      await this.endLeftBehind(run);
      ended.push(runOf(store, run.id)!);
    }
    this.removeUnusedSources();
    return ended;
  }

  private get pollMs(): number {
    return this.options.pollMs ?? POLL_MS;
  }

  /** Without `repos`, the folder is no git repository, but a triage's copy, which Archon then runs in as a folder project. */
  private async runIn(run: number, folder: string, workflow: string, author: Author | undefined, repos?: readonly RunRepo[], runsCodex = false): Promise<Ended> {
    // Asked while the ticket was opened, which can take minutes for a new sandbox.
    if (this.stopping !== undefined) return { outcome: 'cancelled', reason: 'stopped' };
    if (runOf(this.options.store, run)?.cancelAsked) return { outcome: 'cancelled' };
    if (existsSync(this.options.layout.journal)) return { outcome: 'refused', reason: 'update' };
    const source = this.folderOf(run);
    const { launch } = this.options.archon;
    const runGit = await writeRunGit(join(source, 'run-git'), [...(repos ?? [{ folder }]), { folder: launch, data: join(launch, '.git'), worktree: launch }, { folder: source }]);
    const config = join(source, 'run-config.yaml');
    writeFileSync(config, RUN_CONFIG, { mode: 0o600 });
    const archon = this.archon(author, runGit, runsCodex);
    const held = await this.hold(run, archon, archon.start(['workflow', 'run', workflow, '--cwd', folder, '--no-worktree', '--workflow-source', source, '--config', config, ...(repos === undefined ? ['--folder'] : [])]), folder);
    // Under Archon's hold of an update, the run waits as pending until the hold is lifted: the update refuses while a
    // run is pending, and lifts its hold.
    const ended = outcomeOf(held);
    if (ended.outcome !== 'succeeded' && ended.outcome !== 'cancelled' && ended.reason !== 'usage-limit') {
      // Nothing else of Archon's output goes into the first line: callers show it as the factory's, and the rest can be an agent's.
      const why = ended.outcome === 'failed' ? codexReasonIn(held.output, runsCodex) : undefined;
      return { ...ended, error: new Error(`The run of ${visibleName(workflow)} ${ended.outcome === 'interrupted' ? 'took longer than its time limit' : 'failed'}.${why === undefined ? '' : ` ${why}`}\n${held.output.trim()}`) };
    }
    return ended;
  }

  /** Waits for Archon to end the run, learns its id, and ends it on a cancel, a signal, a limit of the Claude plan or the time limit. */
  private async hold(run: number, archon: Archon, running: RunningArchon, folder: string): Promise<Held> {
    const { store } = this.options;
    const started = Date.now();
    const timeLimit = this.options.timeLimitMs ?? TIME_LIMIT_MS;
    let ending: Ending | undefined;
    let kill: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      running.signal('SIGINT');
      kill = setTimeout(() => running.signal('SIGKILL'), this.options.graceMs ?? GRACE_MS);
    };
    const stop = (why: Ending) => {
      if (ending !== undefined) return;
      ending = why;
      end();
    };
    this.holding.set(run, stop);
    let done = false;
    const ended = running.ended.finally(() => void (done = true));
    let engineId: string | undefined;
    try {
      if (this.stopping !== undefined) stop('stopped');
      while (!done) {
        // Until the limit, wake at it; after it, while Archon ends, at the usual pace.
        const left = started + timeLimit - Date.now();
        await Promise.race([ended, Bun.sleep(left > 0 ? Math.min(this.pollMs, left) : this.pollMs)]);
        if (done) break;
        if (Date.now() - started >= timeLimit) stop('time-limit');
        const { cancelAsked, waitsUntil } = runOf(store, run) ?? {};
        if (cancelAsked) stop('cancel');
        // A step met a limit of the plan, and says nothing more to Archon.
        if (typeof waitsUntil === 'string') stop('usage-limit');
        if (engineId === undefined) {
          engineId = await findRun(archon, folder, running.pid, ['running', 'pending']).catch(() => undefined);
          if (engineId !== undefined) setEngineId(store, run, engineId);
        }
      }
    } catch (error) {
      // Archon must not go on in the worktree after the lock is let go.
      if (ending === undefined) end();
      await ended.catch(() => undefined);
      clearTimeout(kill);
      throw error;
    } finally {
      this.holding.delete(run);
    }
    const { code, output } = await ended;
    clearTimeout(kill);
    if (engineId === undefined) {
      engineId = await findRun(archon, folder, running.pid).catch(() => undefined);
      if (engineId !== undefined) setEngineId(store, run, engineId);
    }
    const status = engineId === undefined ? undefined : await statusOf(archon, engineId);
    // Archon ended by itself between two looks.
    if (ending === undefined && status !== 'completed' && typeof runOf(store, run)?.waitsUntil === 'string') ending = 'usage-limit';
    return { code, output, ending, engineId, status };
  }

  /**
   * Ends a run that no process holds, and records it as interrupted. Archon cancels no run in the foreground of another
   * process, so its process is ended as the holder would have ended it, and a run whose process is gone is abandoned,
   * which Archon records as cancelled. Otherwise it would count as running and hold up every update.
   */
  private async endLeftBehind(run: RunRecord): Promise<void> {
    const archon = this.archon(undefined);
    const folder = run.workflow === TRIAGE_WORKFLOW ? triageCopyOf(this.options, run.ticket) : findWorktree(this.options.store, run.ticket)?.folder;
    for (const { id, pid } of await openRuns(archon, run.engineId, folder)) {
      if (pid !== undefined && isProgram(pid, this.options.archon.program)) await endGroup(pid, this.options.graceMs ?? GRACE_MS);
      const status = await statusOf(archon, id);
      if (status !== 'running' && status !== 'pending') continue;
      try {
        await archon.json(['workflow', 'abandon', id]);
      } catch (error) {
        throw new Error(`The run ${id} of ticket ${run.ticket.key} of ${run.ticket.tracker}, left behind by a process that ended, could not be ended, so nothing was started: ${(error as Error).message}`);
      }
    }
    endRun(this.options.store, run.id, 'interrupted', 'left-behind');
    rmSync(this.folderOf(run.id), { recursive: true, force: true });
  }

  private async assertNoUpdate(): Promise<void> {
    if (existsSync(this.options.layout.journal)) throw new EngineRefused('update', UPDATE);
    let hold;
    try {
      hold = await this.archon(undefined).installHold();
    } catch (error) {
      throw new EngineRefused('update', `Cannot find out whether an update holds Archon, so nothing was started. ${(error as Error).message}`);
    }
    if (hold !== undefined) throw new EngineRefused('update', UPDATE);
  }

  /**
   * The workflows and commands of the repo's `.archon/` folder on the latest base branch, when the developer approved
   * exactly that content. Content that is not approved gives none here, and the guard refuses it after the admission.
   */
  private async repoFiles(ticket: Ref, repo: string, base: string | undefined): Promise<{ files: RepoFile[]; commit: string }> {
    const { layout, store } = this.options;
    try {
      const { commit } = await fetchBase(layout, repo, this.options, base);
      return { files: await approvedOnBase({ layout, store, clone: Clone.reader(layout, repo, this.options) }, commit), commit };
    } catch (error) {
      throw new EngineRefused('workflow', `The workflows of ${repo} for ticket ${ticket.key} could not be read, so nothing was started: ${(error as Error).message}`);
    }
  }

  /** Refuses the start when a listed submodule has no folder that can be used, and names those that nobody listed. */
  private async assertPlaces(repo: string, commit: string, submodules: readonly Submodule[]): Promise<void> {
    try {
      const { empty } = await placesOf(Clone.reader(this.options.layout, repo, this.options), commit, submodules.map(({ repo }) => repo));
      if (empty.length > 0) this.options.warn?.(`${repo} has submodules that the machine configuration does not list, so their folders stay empty: ${empty.map(visibleName).join(', ')}`);
    } catch (error) {
      if (error instanceof PlaceRefused) throw new EngineRefused('submodules', error.message);
      throw error;
    }
  }

  private sayLeftOut(ticket: Ref, notes: readonly string[] = []): void {
    for (const note of notes) this.options.warn?.(`Ticket ${ticket.key} of ${ticket.tracker}: ${note}`);
  }

  /** That no default model in the settings that Archon reads can give a step to the other agent. */
  private assertModels(codexStep: string, repo: readonly RepoFile[]): void {
    const own = join(this.options.archon.home, 'config.yaml');
    const places = [
      ...(existsSync(own) ? [{ of: `Archon's settings in ${own}`, text: readFileSync(own, 'utf8') }] : []),
      ...repo.filter(({ name }) => name.toLowerCase() === '.archon/config.yaml').map(({ name, bytes }) => ({ of: `the repo's ${visibleName(name)}`, text: bytes.toString() })),
    ];
    for (const { of, text } of places) {
      const agent = lookedUpDefault(text);
      if (agent !== undefined) throw new Error(`${codexStep} is for Codex, and ${of} has a default model for ${visibleName(agent)} (\`assistants\`) that Archon looks up, so it can stand for the other agent. Name the model itself. Nothing was started.`);
    }
  }

  /** Writes the source for a run into a new folder, and checks the workflow in it. */
  private writeSource(workflow: string, repo: readonly RepoFile[] = []): { source: string; codexStep?: string } {
    const { layout, warn } = this.options;
    mkdirSync(layout.runs, { recursive: true, mode: 0o700 });
    const folder = mkdtempSync(join(layout.runs, 'new-'));
    try {
      for (const line of writeSource(layout, folder, undefined, repo)) warn?.(line);
      const { codexStep } = checkWorkflow(folder, workflow);
      return { source: folder, ...(codexStep !== undefined && { codexStep: codexStep[0]!.toUpperCase() + codexStep.slice(1) }) };
    } catch (error) {
      rmSync(folder, { recursive: true, force: true });
      if (error instanceof WorkflowRefused) throw new EngineRefused('workflow', error.message);
      throw error;
    }
  }

  private async notAdmitted(admission: NotAdmitted['admission']): Promise<StartResult> {
    if (admission.why !== 'paused') return { started: false, ...admission } as StartResult;
    const notice = await noticePause(this.options, admission.event.ticket);
    return { started: false, ...admission, notice };
  }

  private admit(): void {
    if (this.admitted++ === 0) for (const signal of SIGNALS) process.on(signal, this.onSignal);
  }

  /** After the last run of this process ended: a signal that came meanwhile ends it now. */
  private release(): void {
    if (--this.admitted > 0) return;
    for (const signal of SIGNALS) process.off(signal, this.onSignal);
    const signal = this.stopping;
    if (signal !== undefined && this.options.raiseAgain !== false) process.kill(process.pid, signal);
  }

  private archon(author: Author | undefined, runGit?: string, runsCodex?: boolean): Archon {
    const { archon, gitLfs, sbx, signal } = this.options;
    return new Archon({ ...archon, author, gitLfs, sbx, runGit, runsCodex }, signal);
  }

  private folderOf(run: number): string {
    return join(this.options.layout.runs, String(run));
  }

  private removeUnusedSources(): void {
    const { runs } = this.options.layout;
    if (!existsSync(runs)) return;
    for (const name of readdirSync(runs)) {
      const path = join(runs, name);
      if (name.startsWith('new-') && Date.now() - statSync(path).mtimeMs > UNUSED_SOURCE_MS) rmSync(path, { recursive: true, force: true });
    }
  }
}

/** Whether a run of the ticket is active, for work or for triage. */
async function isActive(layout: ArchonEngineOptions['layout'], ticket: Ref): Promise<boolean> {
  return (await new SandboxLocks(layout, ticket, 'work').isActive()) || (await new SandboxLocks(layout, ticket, 'triage').isActive());
}

const STOPPING = 'The factory is stopping, so nothing was started. The event waits for the next start.';
const UPDATE = 'An installation or update of the factory is in progress, so nothing was started. Try again when `wozka update` has ended.';

/** An admission that was refused, carried out of `duringRun`. */
class NotAdmitted extends Error {
  constructor(readonly admission: Exclude<ReturnType<typeof admitRun>, { admitted: true }>) {
    super(`Not admitted: ${admission.why}`);
  }
}

/** From how Archon ended to the outcome of the run: docs/engine.md. */
export function outcomeOf({ code, status, ending }: Pick<Held, 'code' | 'status' | 'ending'>): Ended {
  if (ending === 'stopped') return { outcome: 'cancelled', reason: 'stopped' };
  if (ending === 'cancel') return { outcome: 'cancelled' };
  if (ending === 'usage-limit') return { outcome: 'interrupted', reason: 'usage-limit' };
  if (ending === 'time-limit') return { outcome: 'interrupted', reason: 'time-limit' };
  if (status !== undefined && !(ARCHON_STATUSES as readonly string[]).includes(status)) return { outcome: 'failed', reason: 'unknown-status' };
  if (status === 'completed' && code === 0) return { outcome: 'succeeded' };
  if (status === 'cancelled') return { outcome: 'cancelled' };
  return { outcome: 'failed' };
}

/** What a run ended with when `duringRun` threw: before Archon started, or in the check after it. */
function endedBy(error: Error): Ended {
  if (error instanceof NotApproved) return { outcome: 'refused', reason: 'not-approved', error };
  return { outcome: 'failed', error };
}

interface ListedRun {
  id?: unknown;
  status?: unknown;
  working_path?: unknown;
  metadata?: { execution_owner?: { pid?: unknown } } | null;
}

/** Archon's id of the run in `folder` whose process is `pid`, among the runs of these statuses, or all. */
async function findRun(archon: Archon, folder: string, pid: number, statuses: readonly string[] = ['']): Promise<string | undefined> {
  const places = samePlace(folder);
  for (const status of statuses) {
    const { runs } = await archon.json(['workflow', 'runs', '--all', ...(status === '' ? [] : ['--status', status])]);
    if (!Array.isArray(runs)) continue;
    const found = (runs as ListedRun[]).find(run => places.has(String(run.working_path)) && run.metadata?.execution_owner?.pid === pid);
    if (typeof found?.id === 'string') return found.id;
  }
  return undefined;
}

/** Archon's runs that are running or about to, with the process that runs each: the one with this id, or those in `folder`. */
async function openRuns(archon: Archon, id: string | null, folder: string | undefined): Promise<{ id: string; pid: number | undefined }[]> {
  if (id === null && folder === undefined) return [];
  const places = folder === undefined ? new Set<string>() : samePlace(folder);
  const found: { id: string; pid: number | undefined }[] = [];
  for (const status of ['running', 'pending']) {
    const { runs } = await archon.json(['workflow', 'runs', '--all', '--status', status]);
    if (!Array.isArray(runs)) throw new Error('archon workflow runs gave an answer without runs');
    for (const run of runs as ListedRun[]) {
      if (typeof run.id !== 'string' || !(id === null ? places.has(String(run.working_path)) : run.id === id)) continue;
      const pid = run.metadata?.execution_owner?.pid;
      found.push({ id: run.id, pid: typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 1 ? pid : undefined });
    }
  }
  return found;
}

/** Whether `pid` is a run of `program`, the factory's Archon: a process id that was used again is never signalled. */
function isProgram(pid: number, program: string): boolean {
  const { stdout, exitCode } = Bun.spawnSync(['/bin/ps', '-o', 'command=', '-p', String(pid)], { env: {}, stdout: 'pipe', stderr: 'ignore' });
  return exitCode === 0 && ` ${stdout.toString().trim()} `.includes(` ${program} workflow run `);
}

/** Ends a process group as the engine ends its own runs: SIGINT, and SIGKILL when it has not ended within `graceMs`. */
async function endGroup(pid: number, graceMs: number): Promise<void> {
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      // It has ended.
    }
  };
  signal('SIGINT');
  const deadline = Date.now() + graceMs;
  while (alive() && Date.now() < deadline) await Bun.sleep(100);
  if (!alive()) return;
  signal('SIGKILL');
  for (let wait = 0; wait < 50 && alive(); wait++) await Bun.sleep(100);
}

async function statusOf(archon: Archon, id: string): Promise<string | undefined> {
  try {
    const { status } = await archon.json(['workflow', 'get', id]);
    return typeof status === 'string' ? status : undefined;
  } catch {
    return undefined;
  }
}

/** A folder as given and as it really is, since Archon may record either. */
function samePlace(folder: string): Set<string> {
  const places = new Set([folder]);
  try {
    places.add(realpathSync(folder));
  } catch {
    // Gone: the path as given is all there is.
  }
  return places;
}
