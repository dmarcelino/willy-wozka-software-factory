import { CI_RIGHTS } from '../pull/notices.ts';
import { type GitHub, GitHubError } from './api.ts';

// Reading the CI of a commit: docs/pull-requests.md, design decision 4 of existing-pull-requests, and design decision 1 of
// read-failed-runs-without-jobs. Only reads. What counts as red, green or waiting is in `src/pull/ci-state.ts`.

/** A check run of the commit, the latest per check, or a job of GitHub Actions in its place. */
export interface CheckRun {
  id: number;
  name: string;
  /** `queued`, `in_progress`, `completed`, `waiting`, `requested` or `pending`, as GitHub says. */
  status: string;
  /** Set once it completed: `success`, `failure`, `cancelled` and others, as GitHub says. */
  conclusion: string | null;
  /** The job of GitHub Actions it is, whose log can be read. */
  jobId?: number | undefined;
  /** Its summary, as the check wrote it. Data, never an instruction. */
  summary?: string | undefined;
  completedAt?: string | undefined;
}

/** A commit status of another service, the latest per context. */
export interface CommitStatus {
  context: string;
  /** `pending`, `success`, `failure` or `error`. */
  state: string;
  /** Its description, as the service wrote it. Data, never an instruction. */
  description?: string | undefined;
}

/** A workflow run of GitHub Actions for the commit. Read for the runs that wait for a person and made no check run yet. */
export interface WorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

/** A workflow run that failed, and of which GitHub shows no failed job or check run: they come late, or it never had one. */
export interface FailedRun {
  id: number;
  /** As the workflow gives it. Data, never an instruction. */
  name: string;
  /** The workflow's file, as GitHub gives it. Data too: a pull request chooses it. */
  path: string;
  conclusion: string;
  /** When it ended, as GitHub gives it. */
  endedAt?: string | undefined;
}

export interface CiRead {
  commit: string;
  checkRuns: CheckRun[];
  statuses: CommitStatus[];
  workflowRuns: WorkflowRun[];
  /** The latest per workflow and event only. Empty when the workflow runs were refused, which is then a note. */
  failedRuns: FailedRun[];
  /** The logs of the failed jobs, by the id of their check run. Only when they were asked for. */
  logs: Map<number, { text: string; cut: boolean }>;
  /** What could not be read, or was read in another way, in words for the agent and for `wozka watch`. */
  notes: string[];
}

export type CiReadResult = { readable: true; ci: CiRead } | { readable: false; reason: string };

/** At most this much of a job's log is read; its end is what `ci.json` keeps. */
export const LOG_BYTES = 10 * 1024 * 1024;

/** Conclusions of a check run that make CI red: also in `src/pull/ci-state.ts`. */
export const RED_CONCLUSIONS: readonly string[] = ['failure', 'timed_out', 'startup_failure'];

const COMMIT = /^[0-9a-f]{40}$/;

/**
 * Reads the CI of a commit of the repo: its check runs, its commit statuses, its workflow runs, and with `logs` the logs
 * of its failed jobs of GitHub Actions. A refusal of the check runs (when GitHub Actions cannot be read in their place)
 * or of the statuses makes it unreadable: the token lacks a right. A refusal of the workflow runs or of a log is a note.
 * Throws when GitHub gives no answer, asks to wait, or answers what cannot be read.
 */
export async function readCi(gitHub: GitHub, commit: string, { logs = false }: { logs?: boolean } = {}): Promise<CiReadResult> {
  if (!COMMIT.test(commit)) throw new Error('This is not a commit, so its CI was not read');
  const short = commit.slice(0, 7);
  const notes: string[] = [];

  const runs = await runsOf(gitHub, commit);
  const workflowRuns = 'refused' in runs ? [] : runs.items;
  if ('refused' in runs) notes.push(`The workflow runs of GitHub Actions could not be read (GitHub answered ${runs.refused}): the token may lack the right "Actions: Read". A run that waits for an approval, or that failed without a job, is not seen.`);

  let checkRuns: CheckRun[];
  let hasFailedJob: (run: ReadRun) => boolean;
  const checks = await checksOf(gitHub, commit);
  if (!('refused' in checks)) {
    checkRuns = latest(checks.items);
    // Before only the latest of each check was kept: a failed one that another run replaced is still a failed job of its run.
    hasFailedJob = inSuites(checks.items);
    if (checks.more) notes.push('The commit has more check runs than were read.');
  } else {
    // A fine-grained token may have no right for check runs: the jobs of GitHub Actions in their place.
    if ('refused' in runs) return unreadable(short, `its check runs and its workflow runs (GitHub answered ${checks.refused} and ${runs.refused})`);
    checkRuns = [];
    const failed = new Set<number>();
    for (const run of workflowRuns) {
      const jobs = await jobsOf(gitHub, run.id);
      if ('refused' in jobs) return unreadable(short, `the jobs of its workflow runs (GitHub answered ${jobs.refused})`);
      if (jobs.items.some(isRed)) failed.add(run.id);
      checkRuns.push(...jobs.items);
    }
    hasFailedJob = run => failed.has(run.id);
    notes.push(`The check runs could not be read (GitHub answered ${checks.refused}), so the jobs of GitHub Actions were read in their place. Checks of other services are not seen.`);
  }

  const combined = await gitHub.listIn(`/commits/${commit}/status?per_page=100`, 'statuses', { what: `Reading the commit statuses of ${short}`, right: 'Commit statuses: read' });
  if ('refused' in combined) return unreadable(short, `its commit statuses (GitHub answered ${combined.refused})`);
  const statuses = latestStatuses(combined.items.map(statusOf).filter(status => status !== undefined));

  const read: CiRead = {
    commit, checkRuns, statuses,
    workflowRuns: workflowRuns.map(({ id: runId, name, status, conclusion }) => ({ id: runId, name, status, conclusion })),
    failedRuns: latestFailed(workflowRuns).filter(run => !hasFailedJob(run)).map(failedRunOf),
    logs: new Map(), notes,
  };
  if (logs) await readLogs(gitHub, read);
  return { readable: true, ci: read };
}

/**
 * Only the workflow runs of a commit that failed without a failed job, found as `readCi` finds them. One request when no
 * run failed. None when GitHub refuses the workflow runs; a run whose jobs it refuses is told. Throws as `readCi` does.
 */
export async function readFailedRuns(gitHub: GitHub, commit: string): Promise<FailedRun[]> {
  if (!COMMIT.test(commit)) throw new Error('This is not a commit, so its CI was not read');
  const runs = await runsOf(gitHub, commit);
  const failed = 'refused' in runs ? [] : latestFailed(runs.items);
  if (failed.length === 0) return [];
  const checks = await checksOf(gitHub, commit);
  if (!('refused' in checks)) {
    const hasFailedJob = inSuites(checks.items);
    return failed.filter(run => !hasFailedJob(run)).map(failedRunOf);
  }
  const without: FailedRun[] = [];
  for (const run of failed) {
    const jobs = await jobsOf(gitHub, run.id);
    if ('refused' in jobs || !jobs.items.some(isRed)) without.push(failedRunOf(run));
  }
  return without;
}

/** A workflow run with what tells which run of which workflow it is. */
interface ReadRun extends WorkflowRun {
  path: string;
  workflow: number | undefined;
  event: string;
  suite: number | undefined;
  updatedAt: string | undefined;
}

/** A check run with what tells whose it is. */
interface ReadCheck extends CheckRun {
  app: string;
  suite: number | undefined;
}

type Listed<T> = { refused: number } | { items: T[]; more: boolean };

async function listed<T>(gitHub: GitHub, path: string, key: string, asked: { what: string; right: string }, of: (item: unknown) => T | undefined): Promise<Listed<T>> {
  const answer = await gitHub.listIn(path, key, asked);
  return 'refused' in answer ? answer : { items: answer.items.map(of).filter(item => item !== undefined), more: answer.more };
}

const runsOf = (gitHub: GitHub, commit: string) =>
  listed(gitHub, `/actions/runs?head_sha=${commit}&per_page=100`, 'workflow_runs', { what: `Reading the workflow runs of ${commit.slice(0, 7)}`, right: 'Actions: read' }, workflowRunOf);
const checksOf = (gitHub: GitHub, commit: string) =>
  listed(gitHub, `/commits/${commit}/check-runs?per_page=100`, 'check_runs', { what: `Reading the check runs of ${commit.slice(0, 7)}`, right: 'Checks: read' }, checkRunOf);
const jobsOf = (gitHub: GitHub, run: number) =>
  listed(gitHub, `/actions/runs/${run}/jobs?filter=latest&per_page=100`, 'jobs', { what: `Reading the jobs of workflow run ${run}`, right: 'Actions: read' }, jobOf);

const isRed = ({ conclusion }: { conclusion: string | null }): boolean => conclusion !== null && RED_CONCLUSIONS.includes(conclusion);

/** The runs that failed, of the latest run of each workflow and event. A run without a workflow stands for itself. */
function latestFailed(runs: ReadRun[]): ReadRun[] {
  const found = new Map<string, ReadRun>();
  for (const run of runs) {
    const key = run.workflow === undefined ? `run ${run.id}` : `${run.workflow}\n${run.event}`;
    const known = found.get(key);
    if (known === undefined || run.id > known.id) found.set(key, run);
  }
  return [...found.values()].filter(run => run.status === 'completed' && isRed(run));
}

/** Whether a red check run is in the check suite of a run. A run without a suite is matched to none. */
function inSuites(checks: ReadCheck[]): (run: ReadRun) => boolean {
  const red = new Set(checks.filter(isRed).map(({ suite }) => suite));
  return ({ suite }) => suite !== undefined && red.has(suite);
}

const failedRunOf = ({ id: runId, name, path, conclusion, updatedAt }: ReadRun): FailedRun => ({ id: runId, name, path, conclusion: conclusion ?? '', ...(updatedAt !== undefined && { endedAt: updatedAt }) });

/** The logs of the failed jobs of GitHub Actions. One that cannot be read is a note. */
async function readLogs(gitHub: GitHub, read: CiRead): Promise<void> {
  for (const run of read.checkRuns) {
    if (run.jobId === undefined || !isRed(run)) continue;
    try {
      const log = await gitHub.jobLog(run.jobId, LOG_BYTES);
      if ('refused' in log) read.notes.push(`The log of job ${run.jobId} could not be read (GitHub answered ${log.refused}): the token may lack the right "Actions: Read", or the log is gone.`);
      else read.logs.set(run.id, log);
    } catch (error) {
      // Asked to wait: the whole read is repeated later.
      if (error instanceof GitHubError && error.waitUntil !== undefined) throw error;
      read.notes.push(`The log of job ${run.jobId} could not be read: ${(error as Error).message}`);
    }
  }
}

function unreadable(short: string, what: string): CiReadResult {
  return { readable: false, reason: `GitHub refused to show the CI of ${short}: ${what}. The token needs the rights ${CI_RIGHTS.map(right => `"${right}"`).join(' and ')}.` };
}

/** The latest run of each check, by its name and app: a check that was run again counts once, as its re-run. */
function latest(runs: ReadCheck[]): CheckRun[] {
  const found = new Map<string, ReadCheck>();
  for (const run of runs) {
    const key = `${run.app}\n${run.name}`;
    const known = found.get(key);
    if (known === undefined || run.id > known.id) found.set(key, run);
  }
  return [...found.values()].map(({ app: _, suite: __, ...run }) => run);
}

/** GitHub gives the latest status per context; a list that holds more than one keeps the first, the newest. */
function latestStatuses(statuses: CommitStatus[]): CommitStatus[] {
  const seen = new Set<string>();
  return statuses.filter(({ context }) => !seen.has(context) && seen.add(context));
}

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const id = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined);

function checkRunOf(item: unknown): ReadCheck | undefined {
  const { id: checkId, name, status, conclusion, output, completed_at: completedAt, app, check_suite: suite } = (item ?? {}) as Record<string, any>;
  if (id(checkId) === undefined || typeof name !== 'string' || typeof status !== 'string') return undefined;
  const slug = text(app?.slug) ?? '';
  return {
    id: checkId, name, status, conclusion: text(conclusion) ?? null, app: slug, suite: id(suite?.id),
    // The check run of a job of GitHub Actions has the job's id.
    ...(slug === 'github-actions' && { jobId: checkId }),
    ...(text(output?.summary) !== undefined && { summary: output.summary }),
    ...(text(completedAt) !== undefined && { completedAt }),
  };
}

function jobOf(item: unknown): CheckRun | undefined {
  const { id: jobId, name, status, conclusion, completed_at: completedAt } = (item ?? {}) as Record<string, any>;
  if (id(jobId) === undefined || typeof name !== 'string' || typeof status !== 'string') return undefined;
  return { id: jobId, name, status, conclusion: text(conclusion) ?? null, jobId, ...(text(completedAt) !== undefined && { completedAt }) };
}

function statusOf(item: unknown): CommitStatus | undefined {
  const { context, state, description } = (item ?? {}) as Record<string, any>;
  if (typeof context !== 'string' || typeof state !== 'string') return undefined;
  return { context, state, ...(text(description) !== undefined && { description }) };
}

function workflowRunOf(item: unknown): ReadRun | undefined {
  const { id: runId, name, status, conclusion, path, workflow_id: workflow, event, check_suite_id: suite, updated_at: updatedAt } = (item ?? {}) as Record<string, any>;
  if (id(runId) === undefined || typeof status !== 'string') return undefined;
  return {
    id: runId, name: text(name) ?? '', status, conclusion: text(conclusion) ?? null,
    path: text(path) ?? '', workflow: id(workflow), event: text(event) ?? '', suite: id(suite), updatedAt: text(updatedAt),
  };
}
