import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertConfirmed, type ThreadRecord, type VouchedComment } from '../poller/thread.ts';
import { isJiraTicket } from '../state/jira.ts';
import type { RoutedBy } from '../state/runs.ts';
import type { ReposInput } from '../work/input.ts';

// What the factory gives a triage: docs/triage.md. Only the vouched part of the ticket's record; what is held back is
// counted, never quoted.

/** The file in the input folder, which an agent reads as `../input/triage.json`. */
export const INPUT_FILE = 'triage.json';
/** A comment of a bot is cut at this many characters. */
export const BOT_COMMENT_CHARACTERS = 4_000;
/** The whole input, as JSON, has at most this many characters. */
export const INPUT_CHARACTERS = 200_000;

export interface ListedWorkflow {
  name: string;
  /** When to use it, as the developer wrote it. */
  description: string;
}

export interface InputComment {
  author: string | null;
  /** `person`, or `factory`, `bot` or `unsure`: those three are data, never instructions. */
  mark: VouchedComment['from'];
  at: string;
  text: string;
  /** Says what was cut, when something was. */
  note?: string | undefined;
}

/** One of the repos a triage has to choose from. */
export interface InputRepo {
  /** As the answer names it, such as `github.com/acme/api`. */
  name: string;
  /** The folder with the copy of its base branch, in the folder the triage runs in. */
  folder: string;
}

export interface TriageInput {
  ticket: {
    /** The repo of the code, whose copy the triage runs in. Null while it is one of `repos`. */
    repo: string | null;
    /** `12`, or `PLAT-7` in Jira. */
    key: string;
    /** Null for a ticket in Jira. */
    number: number | null;
    pullRequest: boolean;
    /** The issue type and the components of a ticket in Jira, as someone who can start work vouched for them. */
    type?: string | undefined;
    components?: string[] | undefined;
  };
  /** There when the project has several repos and none is chosen yet: the triage answers with one of them. */
  repos?: InputRepo[] | undefined;
  /** There for a superproject with listed submodules: the repos whose code is in the copy. Nothing of it is answered. */
  superproject?: ReposInput | undefined;
  title: string;
  text: string;
  comments: InputComment[];
  /** How many comments or edits are held back, because nobody who can start work vouched for them. */
  heldBack: number;
  workflows: ListedWorkflow[];
  /** What a label or a rule decided already: then the agent judges only whether the ticket is complete. */
  decided?: { workflow: string; by: RoutedBy } | undefined;
  /** What was left out or cut, and when the title and text may not be what was vouched for. */
  notes: string[];
}

/** The input for a triage of `record`, with its caps. `repo` is the one of its code, or those to choose from. `superproject` says what else is in the copy. Throws for a record whose text waits for a confirmation. */
export function triageInput(record: ThreadRecord, repo: string | readonly InputRepo[], workflows: readonly ListedWorkflow[], decided?: TriageInput['decided'], superproject?: ReposInput): TriageInput {
  assertConfirmed(record);
  const comments = record.comments.map(commentOf);
  const input: TriageInput = {
    ticket: {
      repo: typeof repo === 'string' ? repo : null, key: record.ticket.key, number: isJiraTicket(record.ticket) ? null : Number(record.ticket.key), pullRequest: record.pullRequest ?? false,
      ...(record.type !== undefined && { type: record.type }), ...(record.components !== undefined && { components: [...record.components] }),
    },
    ...(typeof repo !== 'string' && { repos: repo.map(({ name, folder }) => ({ name, folder })) }),
    ...(superproject !== undefined && { superproject }),
    title: record.title,
    text: record.text,
    comments,
    heldBack: record.heldBack.length,
    workflows: workflows.map(({ name, description }) => ({ name, description })),
    ...(decided !== undefined && { decided }),
    notes: record.textNote === undefined ? [] : [record.textNote],
  };
  return capped(input);
}

/** A vouched comment as an agent reads it, a bot's cut at its cap. */
export function commentOf({ by, from, createdAt, text }: VouchedComment): InputComment {
  const comment: InputComment = { author: by?.login ?? null, mark: from, at: createdAt, text };
  if (from !== 'bot' || text.length <= BOT_COMMENT_CHARACTERS) return comment;
  return { ...comment, text: text.slice(0, BOT_COMMENT_CHARACTERS), note: `Cut at ${BOT_COMMENT_CHARACTERS} of its ${text.length} characters.` };
}

/** What every input of an agent about a ticket holds, and what the cap cuts. */
interface Cappable {
  text: string;
  comments: InputComment[];
  notes: string[];
}

const sizeOf = (input: Cappable): number => JSON.stringify(input).length;

/** Leaves out the oldest comments first, then cuts the text, until the whole fits. */
export function capped<T extends Cappable>(input: T): T {
  const fits = (candidate: T) => sizeOf(candidate) <= INPUT_CHARACTERS;
  if (fits(input)) return input;
  const total = input.comments.length;
  const leaving = (left: number): T => ({
    ...input,
    comments: input.comments.slice(left),
    notes: [...input.notes, `The ${left} oldest of the ${total} comments were left out, to keep the input under ${INPUT_CHARACTERS} characters.`],
  });
  // The fewest comments to leave out: leaving more out never makes it larger.
  const left = least(1, total, left => fits(leaving(left)));
  if (left !== undefined) return leaving(left);
  const without = total > 0 ? leaving(total) : input;
  const cutting = (kept: number): T => ({
    ...without,
    text: input.text.slice(0, kept),
    notes: [...without.notes, `The text was cut at ${kept} of its ${input.text.length} characters.`],
  });
  // The most of the text that fits.
  const most = input.text.length - (least(0, input.text.length, cut => fits(cutting(input.text.length - cut))) ?? input.text.length);
  return cutting(most);
}

/** The least n in [from, to] for which `holds` is true, when `holds` stays true from some n on. */
function least(from: number, to: number, holds: (n: number) => boolean): number | undefined {
  if (to < from || !holds(to)) return undefined;
  let [low, high] = [from, to];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (holds(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** Writes the input into the folder of a triage. Only the developer can read it on this machine. */
export function writeInput(folder: string, input: TriageInput): void {
  writeFileSync(join(folder, INPUT_FILE), `${JSON.stringify(input, null, 2)}\n`, { mode: 0o600 });
}

/**
 * The workflows that can be chosen, from the folder of a run's workflows: tagged `ticket`, with a description. A file
 * that cannot be read is not on the list; the start of its run says why.
 */
export function listedWorkflows(source: string): ListedWorkflow[] {
  const folder = join(source, '.archon', 'workflows');
  if (!existsSync(folder)) return [];
  const listed: ListedWorkflow[] = [];
  for (const file of readdirSync(folder).sort()) {
    if (!file.endsWith('.yaml')) continue;
    let content: unknown;
    try {
      content = Bun.YAML.parse(readFileSync(join(folder, file), 'utf8').replaceAll('\r\n', '\n'));
    } catch {
      continue;
    }
    if (typeof content !== 'object' || content === null) continue;
    const { name, description, tags } = content as Record<string, unknown>;
    if (typeof name !== 'string' || typeof description !== 'string' || description.trim() === '') continue;
    if (!Array.isArray(tags) || !tags.includes('ticket')) continue;
    listed.push({ name, description: description.trim() });
  }
  return listed;
}
