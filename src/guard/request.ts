import { describeExtras, EXTRAS_FILE, readExtras } from '../sandbox/extras.ts';
import { type ApprovalKind, approvalsOf, approve, isApproved } from '../state/approvals.ts';
import { visible, visibleName } from '../visible.ts';
import { ARCHON_FOLDER, type ContentFile, type Found, isProblem, readCommit } from './content.ts';
import { type GuardOptions, lastKept } from './guard.ts';
import { type Change, compare, keep, writeTree } from './kept.ts';

/** One content that the developer is asked about. What is shown and what is approved both come from here, and not from the disk again. */
export interface Request {
  kind: ApprovalKind;
  fingerprint: string;
  /** Where it is, in words. More than one when the same content is there. */
  places: string[];
  files: ContentFile[];
  /** The content in the clone, for the next comparison. */
  tree: string;
  /** What changed since the last approval. Undefined when there is nothing to compare with. */
  since: { approvedAt: string; changes: Change[] } | undefined;
  /** Something was approved before, but the clone does not have it any more. */
  lost: boolean;
  /** What a `.wozka/sandbox.yaml` asks for, in words. */
  asks: string | undefined;
}

export interface Asked {
  requests: Request[];
  /** What stays refused whatever the developer answers, in words. */
  refused: string[];
}

export interface Looked {
  commit: string;
  base: string;
  /** What is in the worktree of the ticket, read while nothing ran there. */
  worktree?: { ticket: string; found: Found } | undefined;
}

/** What the developer has not approved yet, of the base branch and of a worktree. */
export async function requestsFor(options: GuardOptions, { commit, base, worktree }: Looked): Promise<Asked> {
  const { clone, layout, store } = options;
  const asked: Asked = { requests: [], refused: [] };
  const add = async (kind: ApprovalKind, place: string, fingerprint: string, files: ContentFile[], asks?: string) => {
    const same = asked.requests.find(request => request.kind === kind && request.fingerprint === fingerprint);
    if (same !== undefined) return void same.places.push(place);
    if (isApproved(store, clone.repo, kind, fingerprint)) return;
    const tree = await writeTree(clone, files, layout);
    const last = await lastKept(options, kind);
    asked.requests.push({
      kind, fingerprint, places: [place], files, tree, asks,
      since: last && { approvedAt: last.approvedAt, changes: await compare(clone, last.tree, tree) },
      lost: last === undefined && approvalsOf(store, clone.repo).some(approval => approval.kind === kind),
    });
  };
  const addFolder = async (place: string, found: Found) => {
    if (isProblem(found)) asked.refused.push(`${visibleName(found.name)} ${place}: ${found.problem}.`);
    else if (found !== undefined) await add('archon', place, found.fingerprint, found.files);
  };

  const onBase = `on the branch ${visibleName(base)}`;
  await addFolder(onBase, await readCommit(clone, commit, layout));
  if (worktree !== undefined) await addFolder(`in the worktree of ticket ${worktree.ticket}`, worktree.found);
  const files = await clone.files(commit);
  const extras = await readExtras(files).catch((error: Error) => void asked.refused.push(visibleName(error.message)));
  if (extras !== undefined) {
    const bytes = Buffer.from(await files.read(EXTRAS_FILE, Infinity));
    await add('sandbox', onBase, extras.sha256, [{ name: EXTRAS_FILE, executable: false, bytes, sha256: extras.sha256 }], describeExtras(extras));
  }
  return asked;
}

/** Records what was shown. The content is kept first, so that an approval never lacks it. */
export async function approveRequests({ clone, store }: GuardOptions, requests: readonly Request[]): Promise<void> {
  for (const { kind, fingerprint, tree } of requests) {
    await keep(clone, kind, fingerprint, tree);
    approve(store, clone.repo, kind, fingerprint);
  }
}

/** What the developer sees of one content before the question, as lines for a terminal of this width. */
export function describeRequest(request: Request, columns: number): string[] {
  const { kind, places, files, since, lost, asks } = request;
  const what = kind === 'archon' ? `${ARCHON_FOLDER}/` : EXTRAS_FILE;
  const shown = since === undefined ? files.toSorted(byRisk).map(wholeFile) : since.changes.toSorted(byRisk).map(change => changedFile(change, files));
  const list = shown.flatMap(({ title }) => margin('  ', title, columns));
  return [
    `${what} ${places.join(' and ')}`,
    since !== undefined
      ? `What changed since the content you approved on ${since.approvedAt.slice(0, 10)}:`
      : lost
        ? 'You approved another content before. The factory no longer has it to compare with, because its clone of the repo was made anew. Everything is shown:'
        : 'You have approved nothing of this kind for this repo yet. Everything is shown:',
    ...list,
    // With full access first, which the file itself may have at its end.
    ...(asks === undefined ? [] : ['', 'All that it asks for:', ...asks.split('\n').flatMap(line => margin('  ', line, columns))]),
    ...shown.flatMap(({ title, text }) => ['', ...margin('', title, columns), ...text.flatMap(line => margin('│ ', line, columns))]),
    '',
    since === undefined ? `All files of ${what}:` : 'All files that changed:',
    ...list,
  ];
}

/** What an approval of these allows. */
export function riskOf(repo: string, requests: readonly Request[]): string {
  return [
    ...(requests.some(({ kind }) => kind === 'archon')
      ? [`Files in ${ARCHON_FOLDER}/ can start programs on this Mac with your rights, outside the sandbox. Files elsewhere in the repo that they start are not checked, and an agent can change them.`]
      : []),
    ...(requests.some(({ kind }) => kind === 'sandbox') ? [`What ${EXTRAS_FILE} asks for is given to every agent that works on this repo.`] : []),
    `The approval counts for exactly this content, in every ticket of ${repo}, until you take it back with: wozka revoke ${repo}`,
  ].join('\n');
}

interface Shown {
  title: string;
  text: string[];
}

function wholeFile({ name, executable, bytes, sha256 }: ContentFile): Shown {
  const title = `${visibleName(name)}${executable ? ' (can be run as a program)' : ''}`;
  const text = textOf(bytes);
  if (text === undefined) return { title, text: [notText(bytes.length, sha256)] };
  return { title, text: text === '' ? ['(empty)'] : linesOf(text) };
}

function changedFile({ name, what, executable, diff }: Change, files: readonly ContentFile[]): Shown {
  const mode = executable === undefined ? '' : executable ? ', can be run as a program' : ', can no longer be run as a program';
  const now = files.find(file => file.name === name);
  const title = `${visibleName(name)} (${what}${mode})`;
  if (diff === undefined) return { title, text: [now === undefined ? 'It was not text, so it is not shown.' : notText(now.bytes.length, now.sha256)] };
  return { title, text: diff === '' ? [what === 'changed' ? '(the same text)' : '(empty)'] : linesOf(diff) };
}

const notText = (size: number, sha256: string): string => `This is not text, so what it does cannot be shown. ${size.toLocaleString('en')} bytes, SHA-256 ${sha256}`;

function linesOf(text: string): string[] {
  const lines = visible(text).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function textOf(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** What acts on this machine first. This follows from the place, and not from what is in a file. */
const ORDER = [/^\.archon\/config\.ya?ml$/i, /^\.archon\/workflows\//i, /^\.archon\/scripts\//i];
const rank = (name: string): number => {
  const place = ORDER.findIndex(pattern => pattern.test(name));
  return place === -1 ? ORDER.length : place;
};
const byRisk = (a: { name: string }, b: { name: string }): number => rank(a.name) - rank(b.name);

/**
 * Puts something in front of a line, and again wherever the terminal would break it. Otherwise text from a repo
 * could be as long as it takes to look like a line of the factory.
 */
function margin(front: string, line: string, columns: number): string[] {
  const room = Math.max(20, columns - Bun.stringWidth(front) - 1);
  const parts: string[] = [];
  let [part, width] = ['', 0];
  for (const character of line.replaceAll('\t', '    ')) {
    const its = Bun.stringWidth(character);
    if (width + its > room) {
      parts.push(part);
      [part, width] = ['', 0];
    }
    part += character;
    width += its;
  }
  return [...parts, part].map(part => `${front}${part}`);
}
