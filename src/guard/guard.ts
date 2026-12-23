import { existsSync } from 'node:fs';
import type { Layout } from '../layout.ts';
import { describeExtras, EXTRAS_FILE, readExtras } from '../sandbox/extras.ts';
import { type ApprovalKind, approvalsOf, isApproved } from '../state/approvals.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import type { Clone } from '../worktree/clone.ts';
import { visibleName } from '../visible.ts';
import { type Content, type ContentFile, type Found, isProblem, readCommit, readContent } from './content.ts';
import { changedNames, keptTree, writeTree } from './kept.ts';

/** Something of a repo that the developer has not approved. */
export interface Missing {
  where: 'base branch' | 'worktree';
  kind: ApprovalKind;
  /** The files concerned: those that changed since the last approval, or all. As in the repo, so make them visible before showing them. */
  files: string[];
  /** Why it can never be approved. Then `files` holds the one it is about. Can repeat text of the repo, so the same holds. */
  problem?: string;
  /** What a `.wozka/sandbox.yaml` asks for, in words. */
  asks?: string;
}

export interface Subject {
  repo: string;
  /** The branch whose files count, by its name. */
  base: string;
  /** The ticket whose worktree it is about. */
  ticket?: Ref | undefined;
  /** The base branch is not the default one, so the command has to name it. */
  named?: boolean | undefined;
}

/** A repo has files that could act on this machine, and the developer has not approved them. */
export class NotApproved extends Error {
  readonly repo: string;
  readonly base: string;
  readonly ticket: Ref | undefined;
  /** What the developer can run to see and approve all of it. Undefined when nothing of it can be approved. */
  readonly command: string | undefined;
  /** The same of the other repos, when a ticket or a triage reads several and more than one has such files. */
  readonly others?: readonly NotApproved[];

  constructor(subject: Subject, readonly missing: readonly Missing[], consequence: string) {
    const command = missing.some(({ problem }) => problem === undefined) ? commandFor(subject) : undefined;
    super(messageOf(subject, missing, command, consequence));
    this.repo = subject.repo;
    this.base = subject.base;
    this.ticket = subject.ticket;
    this.command = command;
  }

  /** For another program. */
  toJSON() {
    const { repo, base, ticket, command, missing, message, others } = this;
    return { repo, base, ticket, command, missing, message, ...(others !== undefined && { others }) };
  }
}

export function commandFor({ repo, base, ticket, named }: Subject): string {
  if (ticket !== undefined) return `wozka approve ${ticket.tracker}/${ticket.key}`;
  return `wozka approve ${repo}${named ? ` --base ${quoted(base)}` : ''}`;
}

/** Anybody who can push can name a branch, and the developer may paste this into a shell. */
const quoted = (text: string): string => (/^[\w./-]+$/.test(text) ? text : `'${visibleName(text).replaceAll("'", `'\\''`)}'`);

const MOST_NAMES = 20;

function messageOf({ repo, base, ticket }: Subject, missing: readonly Missing[], command: string | undefined, consequence: string): string {
  const lines = missing.map(({ where, kind, files, problem, asks }) => {
    const place = where === 'worktree' ? `in the worktree of ticket ${ticket?.key} of ${ticket?.tracker}` : `on the branch ${visibleName(base)}`;
    if (problem !== undefined) return `Cannot be approved, ${place}: ${visibleName(files[0]!)}. ${visibleName(problem)}.`;
    if (kind === 'sandbox') return `${EXTRAS_FILE} ${place} asks for more than a sandbox gets by default:\n${asks}`;
    const more = files.length > MOST_NAMES ? `\n  and ${files.length - MOST_NAMES} more` : '';
    return `Files ${place} that can start programs on this machine:\n${files.slice(0, MOST_NAMES).map(name => `  ${visibleName(name)}`).join('\n')}${more}`;
  });
  return [
    `You have not approved everything that ${repo} asks for. ${consequence}`,
    ...lines,
    ...(command === undefined ? [] : [`See what it is, and approve it, with: ${command}`]),
  ].join('\n');
}

export interface GuardOptions {
  layout: Pick<Layout, 'tmp'>;
  store: Store;
  clone: Clone;
}

/** What is not approved of the base branch at `commit`: its `.archon/` folder first, then its `.wozka/sandbox.yaml`. */
export async function missingOnBase(options: GuardOptions, commit: string): Promise<Missing[]> {
  const { clone, layout, store } = options;
  const archon = await missingOf(options, 'base branch', await readCommit(clone, commit, layout));
  const files = await clone.files(commit);
  try {
    const extras = await readExtras(files);
    if (extras === undefined || isApproved(store, clone.repo, 'sandbox', extras.sha256)) return archon;
    return [...archon, { where: 'base branch', kind: 'sandbox', files: [EXTRAS_FILE], asks: describeExtras(extras) }];
  } catch (error) {
    return [...archon, { where: 'base branch', kind: 'sandbox', files: [EXTRAS_FILE], problem: (error as Error).message.replace(/\.$/, '') }];
  }
}

/**
 * The files of the `.archon/` folder of the base branch at `commit`, when the developer approved exactly that content.
 * Otherwise none: content that changed since the approval, or that was never approved, gives nothing to use.
 */
export async function approvedOnBase(options: GuardOptions, commit: string): Promise<ContentFile[]> {
  const found = await readCommit(options.clone, commit, options.layout);
  if (found === undefined || isProblem(found)) return [];
  return isApproved(options.store, options.clone.repo, 'archon', found.fingerprint) ? found.files : [];
}

/** What is not approved of the `.archon/` in the worktree `folder`. Nothing may run in the sandbox meanwhile. */
export async function missingInWorktree(options: GuardOptions, folder: string): Promise<Missing[]> {
  return existsSync(folder) ? await missingOf(options, 'worktree', readContent(folder)) : [];
}

async function missingOf(options: GuardOptions, where: Missing['where'], found: Found): Promise<Missing[]> {
  if (found === undefined) return [];
  if (isProblem(found)) return [{ where, kind: 'archon', files: [found.name], problem: found.problem }];
  if (isApproved(options.store, options.clone.repo, 'archon', found.fingerprint)) return [];
  return [{ where, kind: 'archon', files: await namesOf(options, found) }];
}

/** The names that say most: what changed since the last approval. Only for the message, so a failure here hides nothing. */
async function namesOf({ clone, layout, store }: GuardOptions, { files }: Content): Promise<string[]> {
  const all = files.map(({ name }) => name);
  const last = await lastKept({ clone, store }, 'archon').catch(() => undefined);
  if (last === undefined) return all;
  return await writeTree(clone, files, layout).then(tree => changedNames(clone, last.tree, tree)).catch(() => all);
}

/** The latest approved content that can still be compared with. */
export async function lastKept({ clone, store }: Pick<GuardOptions, 'clone' | 'store'>, kind: ApprovalKind): Promise<{ tree: string; approvedAt: string } | undefined> {
  for (const approval of approvalsOf(store, clone.repo).filter(approval => approval.kind === kind)) {
    const tree = await keptTree(clone, kind, approval.content);
    if (tree !== undefined) return { tree, approvedAt: approval.approvedAt };
  }
  return undefined;
}
