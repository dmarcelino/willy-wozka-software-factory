import { type MachineConfig, placeOf, projectAt } from '../config/machine.ts';
import { type GitHub, GitHubError } from '../github/api.ts';
import { saysNoToken } from '../github/token.ts';
import { repoIfChosen } from '../state/repo.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { worktreesOf } from '../state/worktrees.ts';
import { look, type Look } from './read.ts';
import { acceptedIn, isAllAccepted, refusedIn } from './accepted.ts';
import { findingLines, nothingFound, othersLine } from './said.ts';

// Whether runs may start in a repo, by what its CI gives to code that nobody read: design decisions 5 and 6 of
// gate-ci-secrets, 6 of judge-each-push, and docs/poller.md. `wozka watch` makes one, looks before each pass, and the dispatcher asks it for each ticket. What is not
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
  /** What was said last, so that it is said once: why nothing starts, and what the developer accepted. */
  refused?: string | undefined;
  accepted?: string | undefined;
  others?: string | undefined;
}

const lower = (repo: string): string => repo.toLowerCase();

export class CiGates {
  private readonly known = new Map<string, Known & { repo: string }>();
  /** Per submodule that was only read at the start: whether it still is, why that is not known, and when it is asked again. */
  private readonly onlyRead = new Map<string, OnlyRead & { still: boolean; problem?: string | undefined; next: number }>();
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
      const before = its.problem;
      try {
        its.still = await this.isStillOnlyRead(its);
        its.problem = undefined;
        its.next = this.now() + LOOK_EVERY_MS;
      } catch (error) {
        if (signal.aborted) return;
        its.still = false;
        its.problem = (error as Error).message;
        its.next = (error instanceof GitHubError ? error.waitUntil : undefined) ?? 0;
      }
      if (its.problem !== before) this.sayOnlyRead(its);
    }
  }

  /** What is new about whether tickets only read a submodule. Nothing when no ticket waits for that. */
  private sayOnlyRead({ repo, superproject, still, problem }: OnlyRead & { still: boolean; problem?: string | undefined }): void {
    if (this.isAccepted(repo) || this.known.has(lower(repo))) return;
    if (problem !== undefined) this.options.err(`No new ticket of ${superproject} starts until it is known whether it can push to ${repo}. ${problem}`);
    else if (still) this.options.out(`${repo}: tickets of ${superproject} still only read it, so it keeps no run from starting.`);
  }

  /**
   * As `checkRepos` in src/work/submodules.ts decides it when a ticket starts: without a token, or when it is public and the
   * superproject is not. Given a token since, tickets push there, and nobody looked at its CI. Throws without an answer.
   */
  private async isStillOnlyRead({ repo, superproject, gitHub }: OnlyRead): Promise<boolean> {
    try {
      if ((await gitHub.checkToken()).visibility !== 'public') return false;
      return (await this.known.get(lower(superproject))?.gitHub.checkToken())?.visibility !== 'public';
    } catch (error) {
      if (saysNoToken(repo, (error as Error).message)) return true;
      throw error;
    }
  }

  /**
   * Whether a run may start for this ticket: in each repo that it can push to. `alone`: it is a pull request that was handed
   * over, which is worked on without the submodules.
   */
  allows(ticket: Ref, alone = false): boolean {
    const repos = this.reposOf(ticket, alone);
    // Before the repo of a Jira ticket is chosen, triage runs, which pushes nothing. When every repo is refused, it could
    // only choose one where nothing starts.
    if (repos === undefined) return (projectAt(this.config, placeOf(ticket))?.repos ?? []).some(repo => this.isOpen(repo));
    return repos.every(repo => (this.isUnanswered(repo) ? this.isAccepted(repo) : this.isOpen(repo)));
  }

  /** Whether a run may start that can push to this repo: asked when it starts, as what it can push to is known only then. */
  allowsRepo(repo: string): boolean {
    return this.isOpen(repo);
  }

  /** Whether nobody knows if tickets push to this submodule. `sayOnlyRead` said so, and a new start would not help. */
  private isUnanswered(repo: string): boolean {
    return this.onlyRead.get(lower(repo))?.problem !== undefined && !this.known.has(lower(repo));
  }

  /** The repos that a ticket can push to. Undefined while the repo of a Jira ticket is not chosen. */
  private reposOf(ticket: Ref, alone: boolean): string[] | undefined {
    const parts = worktreesOf(this.options.store, ticket);
    if (parts.length > 0) return parts.filter(({ readOnly }) => !readOnly).map(({ repo }) => repo);
    const repo = repoIfChosen(this.options.store, ticket);
    if (repo === undefined) return undefined;
    if (alone) return [repo];
    const project = projectAt(this.config, repo);
    // Only a ticket of the superproject works on the submodules.
    const isOwn = project?.repos.some(own => lower(own) === lower(repo)) === true;
    return [repo, ...(isOwn ? (project.submodules ?? []) : []).filter(name => this.onlyRead.get(lower(name))?.still !== true)];
  }

  /** Whether every kind is accepted, so that what is not known of the repo is too. */
  private isAccepted(repo: string): boolean {
    return isAllAccepted(acceptedIn(this.config, repo));
  }

  private isOpen(repo: string): boolean {
    if (projectAt(this.config, repo) === undefined) return this.isUnwatched(repo, 'it is not in the machine configuration any more');
    if (this.isAccepted(repo)) return true;
    const known = this.known.get(lower(repo));
    if (known === undefined) return this.isUnwatched(repo, 'it is not watched, so nobody looked at what its CI gives to code that nobody read. Start wozka watch again');
    return known.found !== undefined && refusedIn(known.found.findings, acceptedIn(this.config, repo)).length === 0;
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
    let lines: { refused?: string; accepted?: string };
    if (found !== undefined) lines = findingLines(this.config, repo, found);
    else if (this.isAccepted(repo)) lines = { accepted: `${repo}: you accepted what its CI gives to code that nobody read, and its workflows could not be read. ${problem}` };
    else lines = { refused: `No run starts in ${repo} until its workflows are read. They show what its CI gives to code that nobody read. ${problem}` };
    const { refused, accepted } = lines;
    if (refused !== undefined && refused !== known.refused) err(refused);
    if (accepted !== undefined && accepted !== known.accepted) err(accepted);
    if (refused === undefined && accepted === undefined && (known.refused ?? known.accepted) !== undefined) out(`${nothingFound(repo)} Runs start there.`);
    // The line on what is accepted was said before, so without this one nothing would say that the repo is open again.
    if (refused === undefined && known.refused !== undefined && accepted !== undefined && accepted === known.accepted) out(`${repo}: you accepted what is left of what its CI gives to code that nobody read. Runs start there.`);
    known.refused = refused;
    known.accepted = accepted;
    const others = found === undefined || found.others.length === 0 ? known.others : othersLine(repo, found.others);
    if (others !== undefined && others !== known.others) err(others);
    known.others = others;
  }
}
