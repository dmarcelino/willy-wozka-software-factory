import { type CiRead, LOG_BYTES, RED_CONCLUSIONS } from '../github/ci.ts';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { IN, writeInputFile } from '../work/input.ts';

// What the factory makes of a commit's CI, and what of it reaches an agent: docs/pull-requests.md, design decision 5 of
// existing-pull-requests, and design decisions 2 and 3 of read-failed-runs-without-jobs. Decisions come from states and conclusions alone, never from a name, a summary or a log.

export type CiState = { state: 'red' | 'green' | 'failed-run' } | { state: 'waiting'; forPerson: boolean };

export const CI_FILE = 'ci.json';

/** Caps of the proposal: per summary, per log, and all logs together. */
export const SUMMARY_CHARS = 4_000;
export const LOG_CHARS = 20_000;
export const ALL_LOGS_CHARS = 100_000;

/** For so long after a workflow run failed, GitHub may not list its failed job yet. */
export const LATE_JOBS_MS = 2 * 60_000;

/** Statuses of a commit status that make CI red. */
const RED_STATUSES: readonly string[] = ['failure', 'error'];

/**
 * Red when a check run concluded `failure`, `timed_out` or `startup_failure`, or a commit status is `failure` or `error`.
 * Waiting while anything has not completed, or waits for a person (`action_required`, or a workflow run that waits for
 * an approval), and while the failed job of a workflow run that just failed may not be listed yet. `failed-run` when nothing
 * is red but a workflow run failed without a failed job. Otherwise green, also with no CI at all. Waiting wins over red:
 * the decision is made on the whole picture.
 */
export function ciStateOf(ci: CiRead, now = Date.now()): CiState {
  let waits = false;
  let forPerson = false;
  for (const run of ci.checkRuns) {
    if (run.status === 'waiting' || run.conclusion === 'action_required') forPerson = true;
    if (run.status !== 'completed' || run.conclusion === 'action_required') waits = true;
  }
  for (const status of ci.statuses) if (status.state === 'pending') waits = true;
  for (const run of ci.workflowRuns) {
    // A first contribution from a fork waits, completed with `action_required`; an environment waits as `waiting`.
    if (run.status === 'waiting' || run.status === 'action_required' || run.conclusion === 'action_required') forPerson = true;
    if (run.status !== 'completed' || run.conclusion === 'action_required') waits = true;
  }
  if (waits || forPerson) return { state: 'waiting', forPerson };
  // A time that is missing or cannot be read is no number, and does not wait: it would wait for good.
  if (ci.failedRuns.some(({ endedAt }) => now - Date.parse(endedAt ?? '') < LATE_JOBS_MS)) return { state: 'waiting', forPerson: false };
  if (isRed(ci)) return { state: 'red' };
  return { state: ci.failedRuns.length > 0 ? 'failed-run' : 'green' };
}

function isRed(ci: CiRead): boolean {
  return ci.checkRuns.some(run => run.conclusion !== null && RED_CONCLUSIONS.includes(run.conclusion)) || ci.statuses.some(status => RED_STATUSES.includes(status.state));
}

/** Text from CI, marked as data. `cut` when it was cut, `left out` when no room was left for it. */
interface Marked {
  mark: 'ci';
  text: string;
  cut?: true;
}

interface InputCheck {
  name: string;
  /** `workflow`: a workflow run that failed, and of which no failed job was found. */
  kind: 'check' | 'status' | 'workflow';
  status: string;
  conclusion: string | null;
  summary?: Marked;
  log?: Marked;
}

export interface CiInput {
  commit: string;
  state: CiState['state'];
  checks: InputCheck[];
  notes: string[];
}

/**
 * What an agent reads of the CI: each check and status, and each workflow that failed without a failed job, with its name,
 * status and conclusion, and for the checks and statuses that are red their summary and the end of their job's log, each
 * marked `ci`, with the caps of the proposal. `notes` says what was
 * cut, left out or could not be read.
 */
export function ciInput(ci: CiRead): CiInput {
  const notes = [...ci.notes];
  const checks: InputCheck[] = [];
  const logs: { check: InputCheck; text: string; cut: boolean; at: string; id: number }[] = [];
  let summariesCut = 0;
  const summary = (text: string): Marked => {
    if (text.length <= SUMMARY_CHARS) return { mark: 'ci', text };
    summariesCut++;
    return { mark: 'ci', text: wholeStart(text, SUMMARY_CHARS), cut: true };
  };
  for (const run of ci.checkRuns) {
    const check: InputCheck = { name: run.name, kind: 'check', status: run.status, conclusion: run.conclusion };
    if (run.conclusion !== null && RED_CONCLUSIONS.includes(run.conclusion)) {
      if (run.summary !== undefined && run.summary !== '') check.summary = summary(run.summary);
      const log = ci.logs.get(run.id);
      if (log !== undefined) {
        if (log.cut) notes.push(`The log of the check "${run.name}" was longer than ${LOG_BYTES / 1024 / 1024} MB: only that much of its start was read, so the end shown is not the end of the job.`);
        logs.push({ check, text: log.text, cut: log.cut, at: run.completedAt ?? '', id: run.id });
      }
    }
    checks.push(check);
  }
  for (const status of ci.statuses) {
    const pending = status.state === 'pending';
    const check: InputCheck = { name: status.context, kind: 'status', status: pending ? 'pending' : 'completed', conclusion: pending ? null : status.state };
    if (RED_STATUSES.includes(status.state) && status.description !== undefined && status.description !== '') check.summary = summary(status.description);
    checks.push(check);
  }
  for (const run of ci.failedRuns) checks.push({ name: run.name, kind: 'workflow', status: 'completed', conclusion: run.conclusion });
  if (summariesCut > 0) notes.push(`${summariesCut} ${summariesCut === 1 ? 'summary was' : 'summaries were'} cut at ${SUMMARY_CHARS.toLocaleString('en')} characters, marked "cut".`);

  // The newest jobs first: when all logs together are too long, those of the oldest jobs are left out.
  logs.sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id);
  let room = ALL_LOGS_CHARS;
  let [cut, left] = [0, 0];
  for (const log of logs) {
    const end = log.text.length > LOG_CHARS ? wholeEnd(log.text, LOG_CHARS) : log.text;
    if (end.length > room) {
      left++;
      log.check.log = { mark: 'ci', text: '', cut: true };
      continue;
    }
    room -= end.length;
    if (end.length < log.text.length || log.cut) cut++;
    log.check.log = { mark: 'ci', text: end, ...((end.length < log.text.length || log.cut) && { cut: true as const }) };
  }
  if (cut > 0) notes.push(`${cut} ${cut === 1 ? 'log was' : 'logs were'} cut to ${cut === 1 ? 'its' : 'their'} last ${LOG_CHARS.toLocaleString('en')} characters, marked "cut".`);
  if (left > 0) notes.push(`${left} ${left === 1 ? 'log was' : 'logs were'} left out, marked "cut" with no text: all logs together are capped at ${ALL_LOGS_CHARS.toLocaleString('en')} characters, and those of the oldest jobs go first.`);
  return { commit: ci.commit, state: ciStateOf(ci).state, checks, notes };
}

/**
 * Writes `.wozka/in/ci.json` into the worktree. Refuses, and writes nothing, when a link or anything but a plain file is
 * in its place: what a link leads to stays as it was. Nothing may run in the ticket's sandbox meanwhile.
 */
export function writeCiInput(folder: string, ci: CiRead): void {
  const found = lstatSync(join(folder, IN, CI_FILE), { throwIfNoEntry: false });
  if (found !== undefined && !found.isFile()) throw new Error(`${IN}/${CI_FILE} in the worktree is ${found.isSymbolicLink() ? 'a link' : 'no plain file'}, so the CI was not written there, and nothing it leads to was changed.`);
  writeInputFile(folder, CI_FILE, `${JSON.stringify(ciInput(ci), null, 2)}\n`);
}

/** The first `chars` characters, without half of a pair of UTF-16 units at the end. */
function wholeStart(text: string, chars: number): string {
  const start = text.slice(0, chars);
  return /[\uD800-\uDBFF]$/.test(start) ? start.slice(0, -1) : start;
}

/** The last `chars` characters, without half of a pair at the start. */
function wholeEnd(text: string, chars: number): string {
  const end = text.slice(-chars);
  return /^[\uDC00-\uDFFF]/.test(end) ? end.slice(1) : end;
}
