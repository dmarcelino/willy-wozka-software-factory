import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

// The answer of a triage: docs/triage.md. A fixed form in fixed files, read as data. The agent wrote every byte of
// it, so nothing in it is followed, run or used as a name of a file.

/** The file that says which answer it is, in the answer folder, which an agent writes as `../answer/answer.json`. */
export const ANSWER_FILE = 'answer.json';
export const QUESTIONS_FILE = 'questions.md';
export const WHY_FILE = 'why.md';
/** No file of an answer may be larger. */
export const ANSWER_BYTES = 64 * 1024;

const WORKFLOW_NAME = /^[A-Za-z0-9][\w.-]{0,99}$/;

export type Answer =
  /** The agent needs answers before work can start. */
  | { questions: string }
  /** The workflow it picked, or null when none fits, and why. `repo` when it had several to choose from, as the factory writes it. */
  | { workflow: string | null; why: string; repo?: string | undefined };

/** The answer cannot be used: the triage failed. The message is for `wozka watch`. */
export class AnswerRefused extends Error {
  constructor(message: string, readonly listed?: readonly string[]) {
    super(message);
  }
}

/**
 * Reads the answer in `folder`. `listed` are the workflows the triage was given, and `repos` the repos it has to choose
 * one of, when there are several: then a workflow comes with a repo, and otherwise it never does. Throws an `AnswerRefused`.
 */
export function readAnswer(folder: string, listed: readonly string[], repos: readonly string[] = []): Answer {
  const text = readPlain(folder, ANSWER_FILE);
  let form: unknown;
  try {
    form = JSON.parse(text);
  } catch {
    throw new AnswerRefused(`The triage's ${ANSWER_FILE} is not JSON.`);
  }
  if (typeof form !== 'object' || form === null || Array.isArray(form)) throw new AnswerRefused(`The triage's ${ANSWER_FILE} is not an object.`);
  const keys = Object.keys(form).sort().join(',');
  const { questions, workflow, why, repo } = form as Record<string, unknown>;
  if (keys === 'questions') {
    if (questions !== QUESTIONS_FILE) throw new AnswerRefused(`The triage's questions have to be in ${QUESTIONS_FILE}, beside ${ANSWER_FILE}.`);
    return { questions: readPlain(folder, QUESTIONS_FILE) };
  }
  if (repos.length > 0 && keys === 'why,workflow') {
    throw new AnswerRefused(`The triage's ${ANSWER_FILE} has no \`repo\`. This project has several, so a workflow has to come with one of those in the input's \`repos\`. If the triage is your own triage.yaml, see docs/triage.md.`);
  }
  if (keys === (repos.length > 0 ? 'repo,why,workflow' : 'why,workflow')) {
    if (why !== WHY_FILE) throw new AnswerRefused(`The triage's reason has to be in ${WHY_FILE}, beside ${ANSWER_FILE}.`);
    if (workflow !== null && (typeof workflow !== 'string' || !WORKFLOW_NAME.test(workflow) || !listed.includes(workflow))) {
      throw new AnswerRefused('The triage picked a workflow that is not one of those it was given.', listed);
    }
    if (repos.length === 0) return { workflow, why: readPlain(folder, WHY_FILE) };
    const chosen = repos.find(known => typeof repo === 'string' && known.toLowerCase() === repo.toLowerCase());
    // What it named instead is the agent's text, so it is not repeated.
    if (chosen === undefined) throw new AnswerRefused(`The triage picked a repo that is not one of those it was given: ${repos.join(', ')}.`);
    return { workflow, why: readPlain(folder, WHY_FILE), repo: chosen };
  }
  throw new AnswerRefused(`The triage's ${ANSWER_FILE} has to hold either questions, or a workflow with why${repos.length > 0 ? ' and repo' : ''}: it holds ${keys === '' ? 'neither' : keys.replaceAll(',', ', ')}.`);
}

/** A regular file directly in the folder, read without following a link, in UTF-8, of at most `ANSWER_BYTES`. */
function readPlain(folder: string, name: string): string {
  let fd: number;
  try {
    // Without O_NONBLOCK, a pipe in its place would wait for a writer for ever.
    fd = openSync(join(folder, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new AnswerRefused(`The triage wrote no ${name}.`);
    if (code === 'ELOOP') throw new AnswerRefused(`The triage's ${name} is a link. Nothing it points at was read.`);
    throw new AnswerRefused(`The triage's ${name} cannot be read: ${code ?? (error as Error).message}.`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new AnswerRefused(`The triage's ${name} is not a plain file.`);
    if (stat.size > ANSWER_BYTES) throw new AnswerRefused(`The triage's ${name} is larger than ${ANSWER_BYTES / 1024} KB.`);
    const bytes = Buffer.alloc(ANSWER_BYTES + 1);
    let read = 0;
    for (let n = 1; n > 0 && read <= ANSWER_BYTES; read += n) n = readSync(fd, bytes, read, bytes.length - read, null);
    if (read > ANSWER_BYTES) throw new AnswerRefused(`The triage's ${name} is larger than ${ANSWER_BYTES / 1024} KB.`);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, read));
    } catch {
      throw new AnswerRefused(`The triage's ${name} is not text in UTF-8.`);
    }
  } finally {
    closeSync(fd);
  }
}
