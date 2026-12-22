import { gitHubFor, type HostStepOptions } from '../host-steps/host-steps.ts';
import { whileIdle } from '../sandbox/ticket-sandbox.ts';
import type { Ref } from '../state/tickets.ts';
import { findWorktree } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { Clone } from '../worktree/clone.ts';
import { assertOnBranch, changesIn } from '../worktree/worktrees.ts';
import { postOnSpecOnce } from './approval.ts';
import { findSpec, recordSpecTakenIn, type SpecRecord } from './records.ts';

// A person's commits on the factory's spec branch of a story: docs/stories.md, and design decision 9 of developer-spec.
// Taken only when they are added on top of the commit the factory last pushed or took, and change only files of the
// ticket's OpenSpec change, with no link or submodule among them. Decided from the factory's own git, never from a text.

/**
 * `nothing`: there is no spec branch of the factory's to read, or GitHub has the recorded commit. `taken`: the worktree
 * is at `commit` now, recorded with GitHub's time `at`. `moved`: the ticket's branch is not at the recorded commit, so
 * nothing was taken, and `line` says it. `refused`: the head `head` cannot be taken; `line` says why, and the spec pull
 * request was told once, unless `notPosted` says why it could not be.
 */
export type Taken =
  | { result: 'nothing' }
  | { result: 'taken'; commit: string; at: string }
  | { result: 'moved'; line: string }
  | { result: 'refused'; head: string; line: string; notPosted?: string | undefined };

/** Why a head is not taken: the branch was rewritten, or which files its commits change that cannot be taken. */
export type Refusal = { why: 'rewritten' } | { why: 'outside' | 'links'; files: string[] };

/** Where a story's changes are: docs/stories.md. */
const CHANGES = 'openspec/changes';
/** A link and a submodule, as `ls-tree` shows them. */
const NOT_PLAIN = new Set(['120000', '160000']);

/**
 * Reads the ticket's spec branch on GitHub and takes the commits a person added there, or tells the spec pull request
 * why they are not taken. For a ticket in `spec-approval` with no run active, before an approval is judged or `spec-fix`
 * starts. Throws when GitHub or the worktree cannot be read, or the worktree is in use: then nothing was taken.
 */
export async function takeSpecCommits(options: HostStepOptions, ticket: Ref): Promise<Taken> {
  const { store, layout } = options;
  const spec = findSpec(store, ticket);
  const known = findWorktree(store, ticket);
  if (!isTakeable(spec) || known === undefined || known.repo.toLowerCase() !== spec.repo.toLowerCase()) return { result: 'nothing' };
  const { branch, change } = spec;
  const pushed = spec.pushedCommit;
  const read = await Clone.use(layout, spec.repo, options, async clone => {
    const there = (await clone.remoteBranches(branch)).commits.get(branch);
    // Gone: its pull request is closed with it, and that close is what the ticket waits for.
    if (there === undefined || there === pushed) return undefined;
    await clone.fetch(branch);
    const head = await clone.fetched(branch);
    if (head === pushed) return undefined;
    // GitHub's time once the factory has read the head: an approval given before it was not for this head.
    const at = await gitHubFor(options, spec.repo).time();
    return { head, at, refusal: await refusalOf(clone, pushed, head, change) };
  });
  if (read === undefined) return { result: 'nothing' };
  const { head, at, refusal } = read;
  const at12 = `${ticket.tracker} #${ticket.key}`;
  if (refusal !== undefined) {
    const fingerprint = new Bun.CryptoHasher('sha256').update(`head ${head}`).digest('hex');
    const notPosted = await postOnSpecOnce(options, ticket, spec, { kind: 'not-taken', fingerprint, text: notTakenComment(spec, head, refusal), what: 'the notice that the commits on the spec branch were not taken' });
    return { result: 'refused', head, notPosted, line: `${at12}: ${refusedLine(spec, head, refusal)}` };
  }
  // With the sandbox stopped, no run active and no shell open.
  const idle = await whileIdle(options, ticket, async ({ folder }) =>
    await Clone.use(layout, spec.repo, options, async clone => {
      const worktree = findWorktree(store, ticket);
      if (worktree?.state !== 'ready' || worktree.branch !== known.branch) throw new Error('Its worktree is not complete, so the commits on its spec branch were not taken');
      const git = clone.worktree(folder);
      await assertOnBranch(git, folder, worktree.branch);
      const now = await clone.commitOf(`refs/heads/${worktree.branch}`);
      // At `head` already: a take that was killed before it was recorded.
      if (now !== pushed && now !== head) return 'moved' as const;
      const changes = await changesIn(git, folder);
      if (changes.length > 0) throw new Error(`Its worktree has changes that are not committed, so the commits on its spec branch were not taken:\n${changes.join('\n')}`);
      if (now !== head) {
        await clone.assertNamesFit(head);
        await clone.fetchLfs(head);
        // A fast-forward: `head` holds `pushed`, and the worktree has nothing that is not committed.
        await git.text(['reset', '--quiet', '--hard', head]);
      }
      if (!store.transaction(db => recordSpecTakenIn(db, ticket, { from: pushed, commit: head, at }))) {
        throw new Error('Its spec record changed while the commits on its spec branch were taken. The next pass looks again');
      }
      return 'taken' as const;
    })
  );
  if (typeof idle === 'string') throw new Error(`Its worktree is in use (${idle === 'shell' ? 'a shell is open' : `a ${idle} is active`}), so the commits on its spec branch were not taken yet`);
  if (idle.result === 'moved') {
    return { result: 'moved', line: `${at12}: the commits on its spec branch were not taken: the ticket's branch is no longer at the commit the factory pushed to the spec branch, which a revision of the spec that did not finish leaves.` };
  }
  return { result: 'taken', commit: head, at };
}

/** A story's open spec record with a commit the factory pushed to a branch it made. Never a developer's spec. */
function isTakeable(spec: SpecRecord | undefined): spec is SpecRecord & { pushedCommit: string; change: string; thread: string } {
  return spec !== undefined && !spec.closed && !spec.byDeveloper && spec.ownBranch && spec.pushedCommit !== undefined && spec.change !== undefined && spec.thread !== undefined;
}

/** Why `head` cannot be taken on top of `pushed`, from the factory's own git, or undefined when it can. */
async function refusalOf(clone: Clone, pushed: string, head: string, change: string): Promise<Refusal | undefined> {
  // 128: the clone has never seen `pushed`, which it pushed itself; then it is not taken either.
  if ((await clone.git.run(['merge-base', '--is-ancestor', pushed, head], { accept: [0, 1, 128] })).code !== 0) return { why: 'rewritten' };
  const folder = `${CHANGES}/${change}/`;
  const names = (await clone.git.text(['diff', '--name-only', '-z', '--no-renames', pushed, head])).split('\0').filter(name => name !== '');
  const outside = names.filter(name => !name.startsWith(folder));
  if (outside.length > 0) return { why: 'outside', files: outside };
  if (names.length === 0) return undefined;
  const modes = new Map(
    (await clone.git.text(['--literal-pathspecs', 'ls-tree', '-r', '-z', head, '--', folder], { exactNames: true })).split('\0').flatMap(line => {
      const [, mode, name] = /^(\d+) \w+ [0-9a-f]+\t([\s\S]+)$/.exec(line) ?? [];
      return mode === undefined ? [] : [[name!, mode] as const];
    })
  );
  const links = names.filter(name => NOT_PLAIN.has(modes.get(name) ?? ''));
  return links.length > 0 ? { why: 'links', files: links } : undefined;
}

const short = (commit: string): string => commit.slice(0, 7);
/** A name that is shown on GitHub as it is: nothing a reader could take for a mention, a link or markup. */
const PLAIN = /^[A-Za-z0-9_][\w.-]*(?:\/[A-Za-z0-9_][\w.-]*)*$/;
const SHOWN = 10;

/** The plain names among `files`, at most ten, in code, and how many are not shown. */
function namesOf(files: readonly string[]): string {
  const plain = files.filter(name => name.length <= 200 && PLAIN.test(name) && !name.includes('..'));
  const shown = plain.slice(0, SHOWN).map(name => `\`${name}\``);
  const rest = files.length - shown.length;
  return [...shown, ...(rest > 0 ? [`${rest} ${rest === 1 ? 'file' : 'files'} whose ${rest === 1 ? 'name is' : 'names are'} not shown`] : [])].join(', ');
}

/** The comment on the spec pull request. Fixed text, short commits, the factory's branch and plain names only. */
export function notTakenComment(spec: Pick<SpecRecord, 'branch' | 'change' | 'pushedCommit'>, head: string, refusal: Refusal): string {
  const pushed = spec.pushedCommit;
  const last = pushed === undefined ? 'the commit the factory pushed last' : `\`${short(pushed)}\`, the commit the factory pushed last,`;
  const why =
    refusal.why === 'rewritten'
      ? `The branch was rewritten: ${last} is no longer in it.`
      : refusal.why === 'outside'
        ? `Its commits change files outside \`${CHANGES}/${spec.change}/\`: ${namesOf(refusal.files)}.`
        : `Its commits add a link or a submodule: ${namesOf(refusal.files)}.`;
  return [
    `The commits on the spec branch \`${spec.branch}\`, up to \`${short(head)}\`, were not taken. ${why}`,
    '',
    `Only commits added on top of the factory's last one, which change only files of \`${CHANGES}/${spec.change}/\`, are taken. Until the branch changes, approvals and comments here start nothing.`,
    '',
    `To go on, push the branch back to ${pushed === undefined ? 'that commit' : `\`${short(pushed)}\``}, or close this pull request to start over.`,
  ].join('\n');
}

function refusedLine(spec: SpecRecord & { pushedCommit: string }, head: string, refusal: Refusal): string {
  const why =
    refusal.why === 'rewritten'
      ? `the branch was rewritten, and the commit the factory pushed last, ${short(spec.pushedCommit)}, is no longer in it`
      : `its commits ${refusal.why === 'outside' ? `change files outside ${CHANGES}/${spec.change}/` : 'add a link or a submodule'}: ${refusal.files.slice(0, SHOWN).map(visibleName).join(', ')}${refusal.files.length > SHOWN ? ` and ${refusal.files.length - SHOWN} more` : ''}`;
  return `the commits on its spec branch ${spec.branch}, up to ${short(head)}, were not taken: ${why}. Approvals and comments start nothing until the branch changes. The spec pull request was told how to go on.`;
}
