import { type MachineConfig, placeOf, projectAt } from '../config/machine.ts';
import { type GitHub, GitHubError } from '../github/api.ts';
import { saysNoToken } from '../github/token.ts';
import { repoIfChosen } from '../state/repo.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { worktreesOf } from '../state/worktrees.ts';
import { look, type Look } from './read.ts';
import { acceptedLine, othersLine, projectNameOf, refusedLine } from './said.ts';

// Whether runs may start in a repo, by what its CI does with secrets: design decisions 5 and 6 of gate-ci-secrets, and
// docs/poller.md. `wozka watch` makes one, looks before each pass, and the dispatcher asks it for each ticket. What is not
// known counts as no: a repo whose workflows could not be read starts nothing.

/** How long an answer counts before the repo is looked at again. */
export const LOOK_EVERY_MS = 10 * 60_000;

export interface CiGatesOptions {
  /** The repos that are watched. */
  repos: readonly { repo: string; gitHub: GitHub }[];
  /** The submodules that tickets only read, so that nothing is pushed there, each with the repo that lists it. */
  onlyRead: readonly OnlyRead[];
  store: Store;
  config: MachineConfig;
  /** A line on standard output: runs start again. */
  out: (line: string) => void;
  /** A line on standard error. */
  err: (line: string) => void;
  signal: AbortSignal;
  now?: (() => number) | undefined;
}

export interface OnlyRead {
  repo: string;
  superproject: string;
  gitHub: GitHub;
}

interface Known {
  gitHub: GitHub;
  /** The last answer. Undefined when there is none, also after one that is too old. */
  found?: Look | undefined;
  /** Kept for the next look, which then asks for less. */
  last?: Look | undefined;
  /** Why there is no answer. */
  problem?: string | undefined;
  /** When it is asked again. */
  next: number;
  /** What was said last, so that it is said once. */
  said?: string | undefined;
  others?: string | undefined;
}

const lower = (repo: string): string => repo.toLowerCase();

export class CiGates {
  private readonly known = new Map<string, Known & { repo: string }>();
  /** Per submodule that was only read at the start: whether it still is, and when that is asked again. */
  private readonly onlyRead = new Map<string, OnlyRead & { still: boolean; next: number }>();
  /** The repos of which it was said that they are not watched. */
  private readonly unwatched = new Set<string>();
  private config: MachineConfig;

  constructor(private readonly options: CiGatesOptions) {
    this.config = options.config;
    for (const { repo, gitHub } of options.repos) this.known.set(lower(repo), { repo, gitHub, next: 0 });
    for (const its of options.onlyRead) this.onlyRead.set(lower(its.repo), { ...its, still: true, next: this.now() + LOOK_EVERY_MS });
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** Asks for each repo without an answer, or with one of 10 minutes ago, and says what is new. `config` is as it is now. */
  async look(config: MachineConfig): Promise<void> {
    this.config = config;
    const { signal } = this.options;
    for (const known of this.known.values()) {
      if (signal.aborted) return;
      if (known.next <= this.now()) {
        try {
          known.found = known.last = await look(known.gitHub, known.repo, known.last);
          known.problem = undefined;
          known.next = this.now() + LOOK_EVERY_MS;
        } catch (error) {
          if (signal.aborted) return;
          if (!(error instanceof GitHubError)) throw error;
          known.found = undefined;
          known.problem = error.message;
          known.next = error.waitUntil ?? 0;
        }
      }
      this.say(known);
    }
    for (const its of this.onlyRead.values()) {
      if (signal.aborted) return;
      if (its.next > this.now()) continue;
      const still = await this.isStillOnlyRead(its);
      its.still = still === true;
      its.next = still === undefined ? 0 : this.now() + LOOK_EVERY_MS;
    }
  }

  /**
   * As `checkRepos` in src/work/submodules.ts decides it when a ticket starts: without a token, or when it is public and the
   * superproject is not. Given a token since, tickets push there, and nobody looked at its CI. Undefined without an answer.
   */
  private async isStillOnlyRead({ repo, superproject, gitHub }: OnlyRead): Promise<boolean | undefined> {
    try {
      if ((await gitHub.checkToken()).visibility !== 'public') return false;
      return (await this.known.get(lower(superproject))?.gitHub.checkToken())?.visibility !== 'public';
    } catch (error) {
      return saysNoToken(repo, (error as Error).message) ? true : undefined;
    }
  }

  /** Whether a run may start for this ticket: in each repo that it can push to. */
  allows(ticket: Ref): boolean {
    const repos = this.reposOf(ticket);
    // Before the repo of a Jira ticket is chosen, triage runs, which pushes nothing. When every repo is refused, it could
    // only choose one where nothing starts.
    if (repos === undefined) return (projectAt(this.config, placeOf(ticket))?.repos ?? []).some(repo => this.isOpen(repo));
    return repos.every(repo => this.isOpen(repo));
  }

  /** Whether a run may start that can push to this repo: asked when it starts, as what it can push to is known only then. */
  allowsRepo(repo: string): boolean {
    return this.isOpen(repo);
  }

  /** The repos that a ticket can push to. Undefined while the repo of a Jira ticket is not chosen. */
  private reposOf(ticket: Ref): string[] | undefined {
    const parts = worktreesOf(this.options.store, ticket);
    if (parts.length > 0) return parts.filter(({ readOnly }) => !readOnly).map(({ repo }) => repo);
    const repo = repoIfChosen(this.options.store, ticket);
    if (repo === undefined) return undefined;
    const project = projectAt(this.config, repo);
    // Only a ticket of the superproject works on the submodules.
    const isOwn = project?.repos.some(own => lower(own) === lower(repo)) === true;
    return [repo, ...(isOwn ? (project.submodules ?? []) : []).filter(name => this.onlyRead.get(lower(name))?.still !== true)];
  }

  private isAccepted(repo: string): boolean {
    return projectAt(this.config, repo)?.ciSecrets === 'accepted';
  }

  private isOpen(repo: string): boolean {
    if (projectAt(this.config, repo) === undefined) return this.isUnwatched(repo, 'it is not in the machine configuration any more');
    if (this.isAccepted(repo)) return true;
    const known = this.known.get(lower(repo));
    if (known === undefined) return this.isUnwatched(repo, 'it is not watched, so nobody looked at what its CI does with secrets. Start wozka watch again');
    return known.found?.findings.length === 0;
  }

  /** Never open. Said once, because no other line says why its tickets wait. */
  private isUnwatched(repo: string, why: string): false {
    const line = `No run starts in ${repo}: ${why}.`;
    if (!this.unwatched.has(line)) this.options.err(line);
    this.unwatched.add(line);
    return false;
  }

  private say(known: Known & { repo: string }): void {
    const { repo, found, problem } = known;
    const { out, err } = this.options;
    const accepted = this.isAccepted(repo);
    let line: string | undefined;
    if (found === undefined) {
      line = accepted
        ? `${repo}: you accepted what its CI does with secrets, and its workflows could not be read. ${problem}`
        : `No run starts in ${repo} until its workflows are read. They show what its CI does with secrets. ${problem}`;
    } else if (found.findings.length > 0) line = accepted ? acceptedLine(repo, found) : refusedLine(repo, found, projectNameOf(this.config, repo));
    if (line !== known.said) {
      if (line !== undefined) err(line);
      else if (known.said !== undefined) out(`${repo}: the check found no job in its CI that gives secrets to code that nobody read. Runs start there.`);
      known.said = line;
    }
    const others = found === undefined || found.others.length === 0 ? known.others : othersLine(repo, found.others);
    if (others !== undefined && others !== known.others) err(others);
    known.others = others;
  }
}
