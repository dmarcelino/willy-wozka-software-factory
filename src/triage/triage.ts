import { DEFAULT_WORKFLOW, placeOf, projectAt, readMachineConfig, type TriageSettings } from '../config/machine.ts';
import { type Engine, EngineRefused, type StartResult, TRIAGE_WORKFLOW, type TriagePlace } from '../engine/engine.ts';
import { NotApproved } from '../guard/guard.ts';
import { type HostStepOptions, postOnIssue, postOnIssueCountedOnce } from '../host-steps/host-steps.ts';
import { readRecord, type ThreadRecord } from '../poller/thread.ts';
import { endTriage, triageCopyOf } from '../sandbox/ticket-sandbox.ts';
import { finishEventIn, type RecordedEvent } from '../state/events.ts';
import { isJiraTicket } from '../state/jira.ts';
import { claimTicketNotice, forgetTicketNotice, routeTicketIn } from '../state/notices.ts';
import { repoIfChosen } from '../state/repo.ts';
import type { RoutedBy } from '../state/runs.ts';
import { findTicket, lineName, moveTicketIn, type Ref, type Stage } from '../state/tickets.ts';
import { visibleName } from '../visible.ts';
import { type Answer, AnswerRefused, readAnswer } from './answer.ts';
import { type Choice, choose, decide, isFailed, repoOfRules } from './choice.ts';
import { listedWorkflows, triageInput, writeInput } from './input.ts';
import { chosenComment, failedComment, type FailureShown, HELD_BACK_COMMENT, NOT_APPROVED_COMMENT, notApprovedComment, questionsComment, textChangedComment } from './notices.ts';

// One triage of a ticket, from its input to its route: docs/triage.md. The engine runs the workflow `triage`; this
// writes what it reads, reads what it answers, chooses, tells the ticket, and records the route with the end of the run.

export interface TriageOptions extends HostStepOptions {
  engine: Engine;
  /** A line for the developer in `wozka watch`. */
  say: (line: string) => void;
}

/** How a triage went, besides the engine's answer. */
export type Triaged =
  | { result: 'routed'; workflow: string; by: RoutedBy; start: StartResult }
  | { result: 'questions'; start: StartResult }
  /** The run failed, or was refused after its admission. The ticket was told; `reason` is for `wozka watch`. */
  | { result: 'failed'; reason: string; start: StartResult }
  /** A repo has files the developer has not approved. `command` approves them; of several such repos, those of the first. */
  | { result: 'not-approved'; command: string | undefined; start: StartResult }
  /** Not started, or stopped: the engine's answer says why. Nothing was told. */
  | { result: 'other'; start: StartResult };

/** A choice that failed, carried out of the run as its error. */
class ChoiceFailed extends Error {
  constructor(readonly choice: Extract<Choice, { failed: string }>) {
    super(
      choice.failed === 'labels'
        ? `The labels ${choice.labels.join(', ')} each ask for a workflow.`
        : `The workflow ${visibleName(choice.workflow)}, chosen by ${choice.by}${choice.label === undefined ? '' : ` (${visibleName(choice.label)})`}, cannot be chosen. Those that can: ${choice.listed.join(', ') || 'none'}.`
    );
  }
}

/** What else a triage is started with. */
export interface TriageStart {
  /** Other new comment events of the ticket that this triage answers too. */
  covers?: readonly number[] | undefined;
  /** The stopped triage run of the same event that this one continues. */
  continues?: number | undefined;
  /** Called once the run is admitted. */
  admitted?: ((run: number) => void) | undefined;
}

/**
 * Triages the ticket of `event`, which is in `triage` or `questions`, on its record as it is now. Throws an
 * `EngineRefused` for a check before the admission, the event then still new.
 */
export async function triage(options: TriageOptions, event: RecordedEvent, { covers = [], continues, admitted }: TriageStart = {}): Promise<Triaged> {
  const { store, layout, engine, say } = options;
  const ticket = event.ticket;
  const stage = findTicket(store, ticket)?.stage;
  if (stage !== 'triage' && stage !== 'questions') throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is not in triage, so it was not triaged`);
  const record = readRecord(options, ticket);
  if (record === undefined) throw new EngineRefused('event', `Ticket ${ticket.key} of ${ticket.tracker} has no record of its thread yet, so it was not triaged.`);
  // Read at each triage: a change counts from the next one.
  let settings: TriageSettings;
  let trigger: string;
  let all: string[];
  try {
    const config = readMachineConfig(layout.config);
    const project = projectAt(config, placeOf(ticket));
    settings = project?.triage ?? { rules: [], default: DEFAULT_WORKFLOW };
    trigger = config.trigger.label;
    all = project?.repos ?? [];
  } catch (error) {
    throw new EngineRefused('config', (error as Error).message);
  }
  // Of the record only: what someone who cannot start work changed since then counts for nothing.
  const properties = { labels: record.labels ?? [], type: record.type, components: record.components };
  const known = repoIfChosen(store, ticket) ?? repoOfRules({ ...properties, rules: settings.rules }) ?? (all.length === 1 ? all[0] : undefined);
  if (known === undefined && all.length === 0) throw new EngineRefused('config', `Ticket ${ticket.key} of ${ticket.tracker} belongs to no project of ${layout.config}, so there is no repo for it and it was not triaged.`);
  await tellHeldBack(options, ticket, record);

  let listed: string[] = [];
  const prepare = (place: TriagePlace) => {
    const workflows = listedWorkflows(place.source);
    listed = workflows.map(({ name }) => name);
    const decided = decide({ ...properties, trigger, rules: settings.rules, listed });
    if (decided !== undefined && isFailed(decided)) throw new ChoiceFailed(decided);
    writeInput(place.input, triageInput(record, known ?? place.copies!.map(({ repo, name }) => ({ name: repo, folder: name })), workflows, decided && { workflow: decided.workflow, by: decided.by }, place.superproject));
  };
  const answered = async (place: TriagePlace, run: number) => {
    const answer = readAnswer(place.answer, listed, known === undefined ? all : []);
    if ('questions' in answer) {
      // No repo is recorded, also not one that a rule named: the next triage chooses anew, on what is vouched then.
      // Not posted: nobody would answer them, so the triage failed, as a run that fails does.
      if (!(await tell(options, ticket, questionsComment(answer.questions), 'the questions of triage'))) throw new QuestionsNotPosted();
      return stage === 'questions' ? undefined : (db: Parameters<typeof finishEventIn>[0]) => moved(moveTicketIn(db, ticket, stage, 'questions'), ticket, stage);
    }
    const repo = known ?? answer.repo!;
    const choice = choose({ ...properties, trigger, rules: settings.rules, listed, picked: answer.workflow, fallback: settings.default });
    if (isFailed(choice)) throw new ChoiceFailed(choice);
    await tell(options, ticket, chosenComment(choice.workflow, choice.by, { label: choice.label, property: choice.property, why: whyOf(answer), repo: isJiraTicket(ticket) && all.length > 1 ? repo : undefined }), 'the choice of triage');
    return (db: Parameters<typeof finishEventIn>[0]) => routeTicketIn(db, ticket, run, { workflow: choice.workflow, by: choice.by, repo: isJiraTicket(ticket) ? repo : undefined }, stage);
  };

  const start = await engine.start({ event: event.id, workflow: TRIAGE_WORKFLOW, covers, continues, admitted, triage: { ...(known === undefined ? { repos: all } : { repo: known }), prepare, answered } });
  if (!start.started) return { result: 'other', start };
  const { run, error } = start;
  if (run.state === 'succeeded') {
    if (run.routedTo === null) return { result: 'questions', start };
    await endTriageOf(options, ticket).catch((failure: Error) => say(`The triage sandbox of ticket ${ticket.key} of ${ticket.tracker} could not be removed: ${failure.message}`));
    return { result: 'routed', workflow: run.routedTo, by: run.routedBy!, start };
  }
  if (error instanceof NotApproved) {
    await tellNotApproved(options, ticket, error);
    return { result: 'not-approved', command: error.command, start };
  }
  // Stopped, killed or met an update: the run is continued, and the ticket is told nothing.
  if (run.state !== 'failed' && !(run.state === 'refused' && run.reason !== 'update')) return { result: 'other', start };
  // Archon's output can hold an agent's text: only the first line of the engine's message, which is the factory's.
  const reason = error instanceof ChoiceFailed || error instanceof AnswerRefused || error instanceof QuestionsNotPosted ? error.message : (error?.message.split('\n')[0] ?? `The run of ${TRIAGE_WORKFLOW} ${run.state === 'failed' ? 'failed' : 'was refused'}.`);
  await tell(options, ticket, failedComment(shownOf(error)), 'the notice that triage failed');
  return { result: 'failed', reason, start };
}

/** Ends a ticket whose issue was closed while it was in triage: its event done, its triage sandbox and copy removed. */
export async function endClosed(options: TriageOptions, event: RecordedEvent): Promise<void> {
  const { store } = options;
  const ticket = event.ticket;
  store.transaction(db => {
    const stage = findTicket(store, ticket)?.stage;
    if (stage === 'triage' || stage === 'questions') moveTicketIn(db, ticket, stage, 'ended');
    finishEventIn(db, event.id);
  });
  await endTriageOf(options, ticket);
}

/**
 * Removes the triage sandbox of a ticket and its copy, and first Archon's project folder of the copy, while the record
 * still names it (docs/engine.md, "What Archon keeps").
 */
async function endTriageOf(options: TriageOptions, ticket: Ref): Promise<void> {
  const copy = triageCopyOf(options, ticket);
  // A folder of Archon's left there takes room and does nothing: it is said, and the sandbox and copy still go.
  if (copy !== undefined) {
    await options.engine.forget([copy]).catch((error: Error) => options.say(`Archon's folder of the triage copy of ticket ${ticket.key} of ${ticket.tracker} could not be removed: ${error.message.split('\n')[0]}`));
  }
  await endTriage(options, ticket);
}

/** Says once per ticket that text is held back, when the record holds some. Names nothing of it. */
export async function tellHeldBack(options: TriageOptions, ticket: Ref, record: ThreadRecord): Promise<void> {
  if (record.heldBack.length === 0 || !claimTicketNotice(options.store, ticket, 'held-back')) return;
  if (!(await tell(options, ticket, HELD_BACK_COMMENT, 'the notice of held-back text'))) forgetTicketNotice(options.store, ticket, 'held-back');
}

/**
 * Says once for each record that waits for a confirmation that nothing starts until then. Names nobody. Returns what to say
 * in `wozka watch` when it could not be posted.
 */
export async function tellTextChanged(options: HostStepOptions, ticket: Ref, { action, unconfirmed, pullRequest }: ThreadRecord): Promise<string | undefined> {
  if (unconfirmed === undefined) return undefined;
  const fingerprint = fingerprintOf(action);
  if (!claimTicketNotice(options.store, ticket, 'text-changed', fingerprint)) return undefined;
  const what = 'the notice that its text was changed';
  try {
    await postOnIssueCountedOnce(options, ticket, textChangedComment({ shown: unconfirmed.by !== undefined, pullRequest: pullRequest === true }), what, 'text-changed-counted', fingerprint);
    return undefined;
  } catch (error) {
    forgetTicketNotice(options.store, ticket, 'text-changed', fingerprint);
    return `${lineName(ticket)}: ${what} could not be posted. ${(error as Error).message}`;
  }
}

const fingerprintOf = ({ key }: ThreadRecord['action']): string => new Bun.CryptoHasher('sha256').update(key).digest('hex');

async function tellNotApproved(options: TriageOptions, ticket: Ref, error: NotApproved): Promise<void> {
  const all = [error, ...(error.others ?? [])];
  for (const { command, message } of all) options.say(`Ticket ${ticket.key} of ${ticket.tracker} waits for your approval. ${command === undefined ? message : `See it, and approve it, with: ${command}`}`);
  // A ticket in Jira can wait for another repo than before, with files of the same names.
  const inJira = isJiraTicket(ticket);
  const fingerprint = new Bun.CryptoHasher('sha256').update(JSON.stringify(inJira ? all.map(({ repo, missing }) => [repo, missing]) : error.missing)).digest('hex');
  if (!claimTicketNotice(options.store, ticket, 'not-approved', fingerprint)) return;
  if (!(await tell(options, ticket, inJira ? notApprovedComment(all.map(({ repo }) => repo)) : NOT_APPROVED_COMMENT, 'the notice that files wait for approval'))) forgetTicketNotice(options.store, ticket, 'not-approved', fingerprint);
}

/** Posts on the ticket's issue. A comment that cannot be posted is said in `wozka watch`, and changes nothing else. */
async function tell(options: TriageOptions, ticket: Ref, text: string, what: string): Promise<boolean> {
  try {
    await postOnIssue(options, ticket, text, what);
    return true;
  } catch (error) {
    options.say(`Ticket ${ticket.key} of ${ticket.tracker}: ${what} could not be posted. ${(error as Error).message}`);
    return false;
  }
}

/** The questions of a triage could not be posted. Its message is the factory's own. */
class QuestionsNotPosted extends Error {
  constructor() {
    super('The questions of triage could not be posted, so the ticket did not move to questions.');
  }
}

function shownOf(error: Error | undefined): FailureShown {
  if (error instanceof ChoiceFailed) return error.choice.failed === 'labels' ? { labels: error.choice.labels } : { workflow: error.choice.workflow, listed: error.choice.listed };
  if (error instanceof AnswerRefused && error.listed !== undefined) return { listed: [...error.listed] };
  return undefined;
}

const whyOf = (answer: Answer): string | undefined => ('why' in answer ? answer.why : undefined);

function moved(done: boolean, ticket: Ref, from: Stage): void {
  if (!done) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is no longer in ${from}, so its questions were not recorded`);
}
