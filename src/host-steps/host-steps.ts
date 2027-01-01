import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { acceptedIn } from '../ci/accepted.ts';
import type { CiOfRepo } from '../ci/at-push.ts';
import { type Found, inShort, projectNameOf } from '../ci/said.ts';
import { type Moment, placeOf, readApp, readApprovedLabel, readLimits, readMachineConfig, readProject, readStatusNames } from '../config/machine.ts';
import { commentFingerprint, developerPoster, GitHub, GitHubError, type Poster, type PullRequest, secondOf } from '../github/api.ts';
import { readFailedRuns } from '../github/ci.ts';
import { appClient, type AppOptions, type InstalledApp, findApp } from '../github/app.ts';
import { type AppKeys, storedAppKeys } from '../github/app-key.ts';
import { storedTokens } from '../github/token.ts';
import type { Author } from '../git.ts';
import { adfFingerprint, markdownOf } from '../jira/adf.ts';
import { JiraError } from '../jira/api.ts';
import { jiraFor, type JiraOptions } from '../jira/connect.ts';
import { moveIssue } from '../jira/move.ts';
import { SITE } from '../jira/types.ts';
import { storedSecrets } from '../credentials/secrets.ts';
import { credentialStore } from '../credentials/store.ts';
import { type AgentFile, MissingFile, OUT, readAgentFile, removeAgentFile } from '../outgoing/agent-file.ts';
import { assertNoSecret, type KnownSecrets, secretsIn } from '../outgoing/secrets.ts';
import { fixComment, laterFixComment, Outgoing } from '../outgoing/text.ts';
import { type SandboxOptions, updateWithin, type Work, withWork } from '../sandbox/ticket-sandbox.ts';
import { commentOf, reviewCommentOf } from '../poller/items.ts';
import { isApprovalText, ownCommentId, ownReviewCommentId, ownReviewId, UNSURE_AFTER_MS, UNSURE_BEFORE_MS } from '../poller/rules.ts';
import { isIn, readRecord, type VouchedReviewComment } from '../poller/thread.ts';
import { claimNotice, Paused, pauseOf } from '../state/breaker.ts';
import { isJiraTicket, issueOf, type JiraIssueRef } from '../state/jira.ts';
import { claimTicketNotice, isTicketNoticeSaid } from '../state/notices.ts';
import { repoOf } from '../state/repo.ts';
import { type Announcement, announceComment, confirmComment, countOnce, countRepliesStep, isOwnIn, type PendingAnnouncement, pendingAnnouncements, seenUnconfirmed, UNCOUNTED, withdrawComment } from '../state/comments.ts';
import { isDeveloperSpec, isTerminalTicket, SPEC_FOLDER } from '../spec/developer.ts';
import { closeSpecIn, findSpec, recordSpecPullIn, recordSpecPushedAtIn } from '../spec/records.ts';
import { coveredBy } from '../review/input.ts';
import { isWorkflowName, latestRun } from '../state/runs.ts';
import { eventsOf } from '../state/events.ts';
import { findThread, recordThreadIn, type Thread, threadsOf } from '../state/threads.ts';
import { findTicket, moveTicketIn, type Ref } from '../state/tickets.ts';
import { CHANGE_FILE, CONFLICT_FILE, writeInputFile } from '../work/input.ts';
import { Clone } from '../worktree/clone.ts';
import { type CommitResult, commitWorktree, hasChanges, mergeIsWaiting } from '../worktree/commit.ts';
import { addsNothing, assertNotSpecBranch, hasOwnChange, type PushResult, pushWorktree } from '../worktree/push.ts';
import { changesIn } from '../worktree/worktrees.ts';
import { findWorktree, type PartRecord, worktreesOf } from '../state/worktrees.ts';
import { recordFixPullIn } from '../pull/fix.ts';
import { findPull } from '../pull/records.ts';
import { failedWorkflowsText, FORK_COMMENT, isVerdict, SUBMODULES_COMMENT, VERDICTS, type Verdict } from '../pull/notices.ts';
import type { CloneOptions } from '../worktree/clone.ts';
import { visible, visibleName } from '../visible.ts';
import { decide, type ProjectResult, type StatusResult } from './status.ts';

// The only ways in which the work of an agent leaves this machine: docs/github.md. Each step is for a ticket. Where it
// goes comes from the factory's records, and text only from a file that the workflow names.

export interface HostStepOptions extends SandboxOptions, Pick<JiraOptions, 'jiraTokens' | 'jiraAddress'> {
  /** Only tests take another server for GitHub's API. */
  address?: string | undefined;
  /** The keys of GitHub Apps. Only tests take another place than the credential store. */
  appKeys?: AppKeys | undefined;
  /** How long to wait for another step of the ticket. By default as long as a step can take. */
  patienceMs?: number | undefined;
}

/** The key of the ticket's issue in Jira, its own or the one linked to it, which each of its commits names at the end. */
export const jiraKeyOf = ({ store }: Pick<HostStepOptions, 'store'>, ticket: Ref): string | undefined => issueOf(store, ticket)?.key;

/**
 * Commits what changed in the worktree. The text holds the message, or the workflow gives it as `message`, and then no
 * file of the agent is read. With `spec`, a change outside `openspec/` or in a submodule of the ticket refuses the commit.
 */
export async function commitWork(
  options: HostStepOptions,
  ticket: Ref,
  { author, text: name, message: fixed, spec = false }: { author: Author; text?: string | undefined; message?: string | undefined; spec?: boolean | undefined }
): Promise<CommitResult> {
  const only = spec ? SPEC_FOLDER : undefined;
  if ((name === undefined) === (fixed === undefined)) throw new Error('A commit takes its message from a file of the agent or from the workflow, not from both or neither. Nothing was committed.');
  if (fixed !== undefined) {
    return await step(options, ticket, async (_, secrets) => {
      const message = Outgoing.message(fixed, jiraKeyOf(options, ticket));
      assertNoSecret(secrets, message, 'The message of the workflow');
      return await commitWorktree({ ...options, onStep: undefined }, ticket, { author, message, secrets, only });
    });
  }
  const named = name!;
  return await step(options, ticket, async ({ folder, branch, base }, secrets) => {
    let file: AgentFile | undefined;
    try {
      file = readAgentFile(folder, named);
    } catch (error) {
      if (!(error instanceof MissingFile)) throw error;
      // Gone with the commit, when the step was killed at its very end and is repeated.
      if (!(await hasChanges({ ...options, onStep: undefined }, ticket))) return { result: 'nothing' };
      // A merge that waits has a message of the factory's when the agent wrote none.
      if (!mergeIsWaiting(options.store, ticket)) throw error;
    }
    const message = Outgoing.message(file?.text ?? `Merge branch '${base}' into ${branch}`, jiraKeyOf(options, ticket));
    assertNoSecret(secrets, message, named);
    const result = await commitWorktree({ ...options, onStep: undefined }, ticket, { author, message, secrets, only });
    file?.remove();
    return result;
  });
}

/**
 * Whether OpenSpec is set up in the worktree: `openspec/` there as a real folder. Follows no link and reads nothing in it.
 * Anything else in its place fails the step.
 */
export async function checkOpenSpec(options: HostStepOptions, ticket: Ref): Promise<{ result: 'set-up' | 'missing' }> {
  return await step(options, ticket, async ({ folder }) => {
    let found;
    try {
      found = lstatSync(join(folder, 'openspec'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { result: 'missing' };
      throw error;
    }
    if (found.isDirectory()) return { result: 'set-up' };
    throw new Error(`openspec in the worktree is ${found.isSymbolicLink() ? 'a link' : 'no folder'}, so whether OpenSpec is set up is not known. Nothing in it was read.`);
  });
}

/** What the step `update` prints. `files` only for a conflict, which then waits in the worktree for an agent. */
export interface UpdateStepResult {
  result: 'current' | 'updated' | 'conflict';
  files?: string[] | undefined;
}

/** The change of a ticket against its base is cut at this many bytes, with a note. */
export const CHANGE_BYTES = 1_000_000;

/** Where the fix agent of a pull request ticket asks for the latest base branch: docs/workflows.md. */
export const UPDATE_FILE = `${OUT}/update.json`;
/** `update.json` is refused from this many bytes on. It holds a reason, and nothing else is read. */
export const UPDATE_BYTES = 4_096;

/**
 * Merges the latest base branch into the ticket's branch, and leaves a conflict in the worktree for an agent. Then writes
 * the ticket's change against that base into `.wozka/in/`, and on a conflict the conflicting files: docs/workflows.md.
 * For a pull request ticket it merges only when the factory's own trial merge conflicts, or with `ifAsked` when the
 * agent asked for the base branch in `update.json`; otherwise it is `current`, and the branch keeps its history. Only the
 * recorded base branch is ever merged. Takes no other text of an agent's. Throws a `NotApproved` when the merge brought
 * content the developer has not approved.
 */
export async function updateWork(options: HostStepOptions, ticket: Ref, { author, ifAsked = false }: { author: Author; ifAsked?: boolean | undefined }): Promise<UpdateStepResult> {
  return await step(options, ticket, async ({ folder, repo, branch, base }) => {
    const pull = findPull(options.store, ticket);
    if (ifAsked && pull === undefined) throw new Error(`update --if-asked is for a pull request handed to the factory, and ticket ${ticket.key} of ${ticket.tracker} is none. Nothing was merged.`);
    await checkTokens(options, ticket);
    // Read before anything is merged: a file that is not of the form fails the step, and changes nothing.
    const asked = ifAsked ? askedForBase(folder) : undefined;
    const merge = pull === undefined || (await mergesBase(options, ticket, { folder, repo, branch, base, asked: asked !== undefined }));
    const update = merge ? await updateWithin(options, ticket, author, { leaveConflict: true }) : { result: 'current' as const };
    asked?.remove();
    await writeChange(options, { repo, branch, base, folder, submodules: worktreesOf(options.store, ticket).filter(({ path }) => path !== '') });
    if (update.result !== 'conflict') return { result: update.result };
    writeInputFile(folder, CONFLICT_FILE, `${JSON.stringify({ files: update.files }, null, 2)}\n`);
    return { result: 'conflict', files: update.files };
  });
}

/**
 * Writes `.wozka/in/change.diff` into a ticket's worktree: the ticket's branch against its merge base with the latest
 * base branch the clone has fetched, cut at `CHANGE_BYTES`. From the factory's own git, in its clone: no program of the
 * repo's runs for a diff. Then the change in each of the `submodules`, with their files named from the superproject's
 * folder. Nothing may run in the ticket's sandbox meanwhile.
 */
export async function writeChange(
  options: Pick<HostStepOptions, 'layout'> & CloneOptions,
  { folder, submodules = [], ...first }: { repo: string; branch: string; base: string; folder: string; submodules?: readonly Pick<PartRecord, 'repo' | 'path' | 'branch' | 'base'>[] | undefined }
): Promise<void> {
  let change = '';
  for (const { repo, path, branch, base } of [{ ...first, path: '' }, ...submodules]) {
    change += await Clone.use(options.layout, repo, options, async clone => {
      const [theirs, ours] = [await clone.fetched(base), await clone.commitOf(`refs/heads/${branch}`)];
      const names = path === '' ? [] : [`--src-prefix=a/${path}/`, `--dst-prefix=b/${path}/`];
      return await clone.git.text(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--binary', ...names, `${theirs}...${ours}`]);
    });
  }
  const cut = Buffer.byteLength(change) > CHANGE_BYTES;
  writeInputFile(folder, CHANGE_FILE, cut ? `${Buffer.from(change).subarray(0, CHANGE_BYTES).toString('utf8')}\n\n[The change was cut at ${CHANGE_BYTES} bytes.]\n` : change);
}

/**
 * `update.json` of the fix agent, when it is there: a plain file, under 4 KB, JSON with a text `why`. Any other key is
 * left alone, so that it names no branch and no commit. Throws for anything else, and says nothing of the content.
 */
function askedForBase(folder: string): AgentFile | undefined {
  let file: AgentFile;
  try {
    file = readAgentFile(folder, UPDATE_FILE);
  } catch (error) {
    if (error instanceof MissingFile) return undefined;
    throw error;
  }
  const wrong = (why: string) => new Error(`${UPDATE_FILE} ${why}. It has to be {"why": "..."}. Nothing was merged.`);
  if (Buffer.byteLength(file.text) >= UPDATE_BYTES) throw wrong(`is ${UPDATE_BYTES} bytes or more`);
  let value: unknown;
  try {
    value = JSON.parse(file.text);
  } catch {
    throw wrong('is not JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value) || typeof (value as { why?: unknown }).why !== 'string') throw wrong('has no reason');
  return file;
}

/**
 * Whether the update of a pull request ticket merges the base branch: when it is asked for, or when the factory's trial
 * merge in its clone conflicts. Never when the branch holds the latest base branch already. Refuses changes that are not
 * committed, as every update does. A worktree that is not `ready` is left to the update itself, which finishes or refuses.
 */
async function mergesBase(options: HostStepOptions, ticket: Ref, { folder, repo, branch, base, asked }: { folder: string; repo: string; branch: string; base: string; asked: boolean }): Promise<boolean> {
  return await Clone.use(options.layout, repo, options, async clone => {
    if (findWorktree(options.store, ticket)?.state !== 'ready') return true;
    const changes = await changesIn(clone.worktree(folder), folder);
    if (changes.length > 0) throw new Error(`${folder} has changes that are not committed, so it was not updated:\n${changes.join('\n')}`);
    await clone.fetch(base);
    const [ours, theirs] = [await clone.commitOf(`refs/heads/${branch}`), await clone.fetched(base)];
    if ((await clone.git.run(['merge-base', '--is-ancestor', theirs, ours], { accept: [0, 1] })).code === 0) return false;
    if (asked) return true;
    // In the clone and not in the worktree, which it leaves as it is. The rules for merging come from the commit.
    const trial = await clone.git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs], { accept: [0, 1], attributesFrom: ours });
    return trial.code === 1;
  });
}

/**
 * Pushes the commits of the ticket to its branch, or with `spec` to its spec branch, and records the spec. With `moved`,
 * GitHub has commits there that are not here, and nothing was pushed.
 */
export async function pushWork(options: HostStepOptions, ticket: Ref, { spec = false }: { spec?: boolean | undefined } = {}): Promise<Pushed> {
  return await step(options, ticket, async ({ repo }, secrets) => {
    // Before it connects: the token reaches only the repo, and a branch of the same name there is not the fork's.
    if (findPull(options.store, ticket)?.fork === true) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is a pull request from a fork, and the factory cannot push to a fork. Nothing was pushed.`);
    // Before it connects too: a developer's spec branch is the developer's, also when the spec comes from a fork.
    assertNotSpecBranch(options.store, ticket, { spec });
    const gitHub = gitHubFor(options, repo);
    await checkTokens(options, ticket);
    // GitHub can have deleted a merged branch already. With nothing more on it, it is not made again.
    const except: string[] = [];
    const parts = spec ? [] : worktreesOf(options.store, ticket).filter(({ readOnly }) => !readOnly);
    if (parts.length > 1) for (const part of parts) if ((await lastPullOf(options, ticket, part)) === 'merged') except.push(part.repo);
    const pushed = await pushWorktree({ ...options, ciOf: name => ciOfRepo(options, name) }, ticket, secrets, { spec, except });
    // GitHub's time after the push, so that an approval from before it does not count for this commit: docs/stories.md.
    // Asked again when the step is repeated after a kill here; until then no approval counts.
    if (spec && pushed.result !== 'moved' && findSpec(options.store, ticket)?.pushedAt === undefined) {
      const at = await gitHub.time();
      options.store.transaction(db => recordSpecPushedAtIn(db, ticket, { commit: pushed.commit, at }));
    }
    const { fix, ...result } = pushed;
    if (fix === undefined) return result;
    // Somebody else's commit is on the branch, and the run added none: there is nothing of the factory's to deliver.
    return { ...result, fix: result.result === 'moved' || !fix.own ? { branch: fix.branch } : await deliverFix(options, ticket, { repo, commit: pushed.commit, secrets, ...fix }) };
  });
}

/** What the step `push` did. `fix`: the commits went to the fix branch of a pull request ticket, and this pull request holds them. */
export interface Pushed extends Omit<PushResult, 'fix'> {
  fix?: { branch: string; number?: number; url?: string } | undefined;
}

/**
 * After a push to the fix branch: its pull request into the branch of the pull request that was handed over, unless one is
 * open or this commit was delivered already, and one comment there for each commit. In the step `push`, so that every workflow that pushes does it: design
 * decision 8 of judge-each-push. The pull request is no thread of the ticket: nothing that happens in it is followed.
 */
async function deliverFix(
  options: HostStepOptions, ticket: Ref,
  { repo, branch, into, found, commit, secrets }: { repo: string; branch: string; into: string; found: Found; commit: string; secrets: KnownSecrets }
): Promise<{ branch: string; number?: number; url?: string }> {
  const { store } = options;
  const gitHub = gitHubFor(options, repo);
  const handed = Number(ticket.key);
  const fix = { number: handed, into, ...inShort(found) };
  const sha256 = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
  const ofCommit = sha256(commit);
  const isSaid = isTicketNoticeSaid(store, ticket, 'fix-commit', ofCommit);
  let pull = await gitHub.openPullRequest(branch, into);
  if (pull === undefined) {
    // This commit was delivered before, and a person closed its pull request: a run that added nothing opens no other one.
    if (isSaid) return { branch };
    const { title, text } = Outgoing.fixPullRequest(fix);
    for (const part of [title, text]) assertNoSecret(secrets, part, 'the text of the pull request with the fix');
    pull = await gitHub.createPullRequest({ branch, base: into, title, text, draft: false });
  }
  const { number, url } = pull;
  store.transaction(db => recordFixPullIn(db, ticket, number));
  const ofPull = sha256(`${repo} ${number}`);
  if (!isSaid) {
    const text = isTicketNoticeSaid(store, ticket, 'fix-pull-request', ofPull) ? laterFixComment(commit, url) : fixComment(fix, url);
    await postText(options, ticket, {
      gitHub, poster: await posterFor(options, repo), place: repo, number: handed, text, what: 'the comment on the fix', secrets,
      // In the transaction that records the comment: a step that is repeated after it says nothing twice.
      confirmed: () => {
        claimTicketNotice(store, ticket, 'fix-pull-request', ofPull);
        claimTicketNotice(store, ticket, 'fix-commit', ofCommit);
      },
    });
  }
  return { branch, number, url };
}

/** What the workflows of a repo are judged with at a push: what its project accepts now, and what GitHub says of an environment. */
function ciOfRepo(options: HostStepOptions, repo: string): CiOfRepo {
  const gitHub = gitHubFor(options, repo);
  // Without a file nothing is accepted. One with a mistake throws, and nothing is pushed.
  const { config } = options.layout;
  const projects = existsSync(config) ? readMachineConfig(config).projects : [];
  return { accepted: acceptedIn({ projects }, repo), project: projectNameOf({ projects }, repo), environmentWaits: name => gitHub.environmentWaits(name) };
}

/**
 * Checks the token of each of the ticket's repos that it may change. A submodule that became public since the run began gets
 * nothing of a superproject that is not.
 */
async function checkTokens(options: HostStepOptions, ticket: Ref): Promise<void> {
  let first: string | undefined;
  for (const { repo, path, readOnly } of worktreesOf(options.store, ticket)) {
    if (readOnly) continue;
    const { visibility } = await gitHubFor(options, repo).checkToken();
    first ??= visibility;
    if (path !== '' && visibility === 'public' && first !== 'public') {
      throw new Error(`The submodule ${repo} is public now, and the superproject of ticket ${ticket.key} of ${ticket.tracker} is not, so its work may not go there. Nothing was sent.`);
    }
  }
}

export interface Opened extends PullRequest {
  /** False when there was one already. That one is as it was. */
  created: boolean;
  /** Why the ticket's issue in Jira has no link to it: Jira did not take one. Absent when it has, or there is no issue. */
  notLinked?: string | undefined;
  /** For a ticket with several repos: one for each that has a change, the superproject's last. The rest is then that of the last. */
  pulls?: OpenedIn[] | undefined;
}

export interface OpenedIn extends Omit<Opened, 'pulls'> {
  repo: string;
}

/**
 * Puts a link to a recorded pull request on the ticket's issue in Jira, once per pull request: Jira replaces a link of the same
 * id. The pull request is open by then, so whatever Jira says, the step goes on, and its result says what is missing.
 */
async function linkOnIssue(options: HostStepOptions, ticket: Ref, repo: string, number: number): Promise<{ notLinked?: string }> {
  const issue = issueOf(options.store, ticket);
  if (issue === undefined) return {};
  try {
    await jiraFor(options, issue.site).link(issue.issueId, { url: `https://${repo}/pull/${number}`, title: `${repo.slice('github.com/'.length)} #${number}` });
    return {};
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { notLinked: `${issue.key} of ${issue.site} got no link to the pull request. ${(error as Error).message}` };
  }
}

/**
 * Opens the pull request of the ticket. The first line of the text is its title. With `spec`, the ticket's spec pull
 * request instead, as a draft from its spec branch, whose approval starts the workflow `then`: docs/stories.md.
 */
export async function openPullRequest(
  options: HostStepOptions,
  ticket: Ref,
  { text: name, draft = false, spec = false, then }: { text: string; draft?: boolean | undefined; spec?: boolean | undefined; then?: string | undefined }
): Promise<Opened> {
  if (spec !== (then !== undefined)) throw new Error('The spec pull request needs the workflow its approval starts, and only it takes one. No pull request was opened.');
  if (then !== undefined && !isWorkflowName(then)) throw new Error(`"${visible(then.slice(0, 100))}" is no workflow. No pull request was opened.`);
  if (spec) return await openSpecPullRequest(options, ticket, { text: name, then: then! });
  if (worktreesOf(options.store, ticket).length > 1) return await openPullRequests(options, ticket, { text: name, draft });
  return await step(options, ticket, async ({ folder, repo, branch, base }, secrets) => {
    // A developer's spec: the code pull request comes from the factory's own branch, and is never the spec pull request.
    const specRecord = findSpec(options.store, ticket);
    const developer = isDeveloperSpec(specRecord) || isTerminalTicket(ticket);
    if (developer && specRecord?.thread !== undefined && specRecord.branch.toLowerCase() === branch.toLowerCase()) {
      throw new Error(`${branch} is the branch of the developer's spec, and the code pull request of ticket ${ticket.key} of ${ticket.tracker} is opened only from the factory's own branch. None was opened.`);
    }
    const gitHub = gitHubFor(options, repo);
    await gitHub.checkToken();
    const found = await gitHub.openPullRequest(branch, base);
    // A second guard: whatever GitHub answered for the branch, the spec pull request is not taken for the code's.
    const open = developer && found !== undefined && specRecord?.thread === String(found.number) ? undefined : found;
    // Before the text is read: it is gone when the step was killed at its very end and is repeated.
    if (open !== undefined) {
      const { answeredAt, draft: _, ...found } = open;
      // From GitHub's time of this answer on: what happened in it before starts nothing.
      recordPullRequest(options, ticket, { repo, number: open.number, at: answeredAt, draft: open.draft === true });
      const linked = await linkOnIssue(options, ticket, repo, open.number);
      removeAgentFile(folder, name);
      return { ...found, created: false, ...linked };
    }
    const file = readAgentFile(folder, name);
    const [first = '', ...rest] = file.text.trimStart().split('\n');
    const title = Outgoing.title(first);
    if (title.text === '') throw new Error(`The first line of ${name} has to be the title of the pull request. None was opened.`);
    // Only of a linked issue: for a ticket in Jira its own line names it already.
    const linkedKey = isJiraTicket(ticket) ? undefined : jiraKeyOf(options, ticket);
    // A story's code pull request links its spec pull request, which is still open then. A developer's spec closes no
    // issue: it links its spec pull request, when there is one, and the factory's mark is all from the terminal.
    const text = developer
      ? Outgoing.developerPullRequest(rest.join('\n'), repo, specRecord?.thread, linkedKey)
      : Outgoing.pullRequest(rest.join('\n'), repo, ticket, specRecord?.closed === false ? specRecord.thread : undefined, linkedKey);
    for (const part of [title, text]) assertNoSecret(secrets, part, name);
    const made = await gitHub.createPullRequest({ branch, base, title, text, draft });
    // So that the poller follows its comments, reviews, merge and close. Killed before this, the repeated step finds it.
    const { answeredAt, draft: _, ...opened } = made;
    recordPullRequest(options, ticket, { repo, number: made.number, at: answeredAt, draft });
    const linked = await linkOnIssue(options, ticket, repo, made.number);
    file.remove();
    return { ...opened, created: true, ...linked };
  });
}

/** The pull requests that a ticket opened for its code, in the order in which they are recorded: never its spec pull request. */
function codePullsOf(options: HostStepOptions, ticket: Ref): Thread[] {
  const spec = findSpec(options.store, ticket);
  return threadsOf(options.store, ticket).filter(
    ({ kind, tracker, key }) => kind === 'pull-request' && !(spec?.thread !== undefined && tracker.toLowerCase() === spec.repo.toLowerCase() && key === spec.thread)
  );
}

/**
 * How the ticket's last code pull request in one of its repos is on GitHub now. `merged`: and the ticket's branch has
 * nothing more; `more`: it was merged, and there is more. `closing`: a person closed it, and the factory has not handled
 * that yet, so the run began before it; `closed`: it has. Undefined when there was none.
 */
async function lastPullOf(options: HostStepOptions, ticket: Ref, part: PartRecord): Promise<'open' | 'merged' | 'more' | 'closing' | 'closed' | undefined> {
  const last = codePullsOf(options, ticket).filter(({ tracker }) => tracker.toLowerCase() === part.repo.toLowerCase()).at(-1);
  if (last === undefined) return undefined;
  const pull = await gitHubFor(options, part.repo).pullRequest(Number(last.key));
  if (pull.merged === true) return (await Clone.use(options.layout, part.repo, options, clone => addsNothing(clone, part))) ? 'merged' : 'more';
  if (pull.state === 'open') return 'open';
  return endedMeanwhile(options, ticket, last) ? 'closing' : 'closed';
}

/** Of a pull request that is not open on GitHub: whether the poller has not seen that yet, or the dispatcher has not handled it. */
const endedMeanwhile = ({ store }: HostStepOptions, ticket: Ref, { tracker, key, open }: Thread): boolean =>
  open || eventsOf(store, ticket).some(event => event.state === 'new' && (event.kind === 'merged' || event.kind === 'closed') && event.thread === key && event.tracker.toLowerCase() === tracker.toLowerCase());

/** Those of the ticket's repos whose branch has a change against the base branch, the submodules first and the superproject last. */
async function changedParts(options: HostStepOptions, ticket: Ref): Promise<PartRecord[]> {
  const parts = worktreesOf(options.store, ticket);
  const changed: PartRecord[] = [];
  for (const part of [...parts.filter(({ path }) => path !== ''), ...parts.filter(({ path }) => path === '')]) {
    if (!part.readOnly && (await Clone.use(options.layout, part.repo, options, clone => hasOwnChange(clone, part)))) changed.push(part);
  }
  return changed;
}

/**
 * Opens the pull requests of a ticket with several repos, one in each repo with a change, with one title and text: design
 * decision 8 of superprojects. One that is open already is found and stays as it is. Each is recorded at once, so that a
 * repeated step finds it. With the last, the ticket moves to `review`.
 */
async function openPullRequests(options: HostStepOptions, ticket: Ref, { text: name, draft }: { text: string; draft: boolean }): Promise<Opened> {
  return await step(options, ticket, async ({ folder }, secrets) => {
    const parts = await changedParts(options, ticket);
    if (parts.length === 0) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no change in any of its repos. No pull request was opened.`);
    await checkTokens(options, ticket);
    const found: (PullRequest | undefined)[] = [];
    for (const { repo, branch, base } of parts) found.push(await openPullOf(options, ticket, { repo, branch, base }));
    // Its text is gone when the step was killed at its very end and is repeated.
    const file = found.includes(undefined) ? readAgentFile(folder, name) : undefined;
    const written = file && titleAndText(file, name);
    const pulls = await openEach(options, ticket, { parts, found, written, what: name, secrets, draft, moves: true });
    if (file === undefined) removeAgentFile(folder, name);
    else file.remove();
    const { repo: _, ...last } = pulls.at(-1)!;
    return { ...last, pulls };
  });
}

/** What a fix run says when its agent wrote no text for a pull request in another repo. */
export const MISSING_TEXT = 'This change belongs to the pull requests below. It was made while their reviews were worked on.';

/**
 * After the push of a fix run: opens a pull request in each of the ticket's repos that has a change and none that is open,
 * with the agent's text when there is one, or else with the ticket's vouched title. For a ticket with one repo it asks
 * GitHub nothing. None is opened where all was merged. One that a person closed during the run is not opened again: the
 * factory takes that repo back once it sees the close. A later run that changes that repo again opens another.
 */
export async function openMissing(options: HostStepOptions, ticket: Ref, { text: name }: { text: string }): Promise<{ result: 'opened' | 'nothing'; pulls: OpenedIn[] }> {
  if (worktreesOf(options.store, ticket).length < 2) return { result: 'nothing', pulls: [] };
  return await step(options, ticket, async ({ folder }, secrets) => {
    const missing: PartRecord[] = [];
    for (const part of await changedParts(options, ticket)) {
      const { repo, branch, base } = part;
      const gitHub = gitHubFor(options, repo);
      await gitHub.checkToken();
      if ((await openPullOf(options, ticket, { repo, branch, base })) !== undefined) continue;
      // Open, and not found above: a person gave it another base branch.
      if (['open', 'merged', 'closing'].includes((await lastPullOf(options, ticket, part)) ?? '')) continue;
      missing.push(part);
    }
    let file: AgentFile | undefined;
    try {
      file = readAgentFile(folder, name);
    } catch (error) {
      if (!(error instanceof MissingFile)) throw error;
    }
    if (missing.length === 0) {
      file?.remove();
      return { result: 'nothing', pulls: [] };
    }
    await checkTokens(options, ticket);
    const written = file === undefined
      ? { title: Outgoing.title(readRecord(options, ticket)?.title || `Ticket ${ticket.key}`), body: MISSING_TEXT }
      : titleAndText(file, name);
    const pulls = await openEach(options, ticket, { parts: missing, found: missing.map(() => undefined), written, what: file === undefined ? "The ticket's title" : name, secrets, draft: false, moves: false });
    file?.remove();
    return { result: 'opened', pulls };
  });
}

/** The open pull request from the ticket's branch in one of its repos, and never its spec pull request. */
async function openPullOf(options: HostStepOptions, ticket: Ref, { repo, branch, base }: Pick<PartRecord, 'repo' | 'branch' | 'base'>): Promise<PullRequest | undefined> {
  const spec = findSpec(options.store, ticket);
  const isSpecs = spec?.thread !== undefined && spec.repo.toLowerCase() === repo.toLowerCase();
  if (isSpecs && spec.branch.toLowerCase() === branch.toLowerCase()) {
    throw new Error(`${branch} is the branch of the spec, and the code pull request of ticket ${ticket.key} of ${ticket.tracker} is opened only from the factory's own branch. None was opened.`);
  }
  const found = await gitHubFor(options, repo).openPullRequest(branch, base);
  return isSpecs && found !== undefined && String(found.number) === spec.thread ? undefined : found;
}

function titleAndText(file: AgentFile, name: string): { title: Outgoing<'title'>; body: string } {
  const [first = '', ...rest] = file.text.trimStart().split('\n');
  const title = Outgoing.title(first);
  if (title.text === '') throw new Error(`The first line of ${name} has to be the title of the pull request. None was opened.`);
  return { title, body: rest.join('\n') };
}

async function openEach(
  options: HostStepOptions,
  ticket: Ref,
  { parts, found, written, what, secrets, draft, moves }: {
    parts: readonly PartRecord[];
    found: readonly (PullRequest | undefined)[];
    /** Undefined only when all were found. */
    written: { title: Outgoing<'title'>; body: string } | undefined;
    what: string;
    secrets: KnownSecrets;
    draft: boolean;
    /** Whether the last of them moves the ticket from `build` to `review`. */
    moves: boolean;
  }
): Promise<OpenedIn[]> {
  const spec = findSpec(options.store, ticket);
  const developer = isDeveloperSpec(spec) || isTerminalTicket(ticket);
  const jiraKey = isJiraTicket(ticket) ? undefined : jiraKeyOf(options, ticket);
  const textFor = ({ repo, path }: PartRecord) =>
    Outgoing.pullRequestOfSeveral(written!.body, repo, {
      ticket: developer ? undefined : ticket,
      jiraKey,
      spec: spec?.thread !== undefined && (developer || !spec.closed) ? { tracker: spec.repo, key: spec.thread } : undefined,
      earlier: codePullsOf(options, ticket),
      pointers: path === '',
    });
  // Before the first is opened: what one text may not hold, none may.
  if (written !== undefined) for (const part of parts) for (const text of [written.title, textFor(part)]) assertNoSecret(secrets, text, what);
  const pulls: OpenedIn[] = [];
  let drafts = false;
  for (const [i, part] of parts.entries()) {
    const { repo, branch, base } = part;
    const open = found[i] ?? (await gitHubFor(options, repo).createPullRequest({ branch, base, title: written!.title, text: textFor(part), draft }));
    const { answeredAt, draft: isDraft, ...opened } = open;
    drafts ||= found[i] === undefined ? draft : isDraft === true;
    // The last one moves the ticket. A draft among them waits until somebody marks it ready.
    recordPullRequest(options, ticket, { repo, number: open.number, at: answeredAt, draft: !moves || i < parts.length - 1 || drafts });
    pulls.push({ repo, ...opened, created: found[i] === undefined, ...(await linkOnIssue(options, ticket, repo, open.number)) });
  }
  return pulls;
}

/**
 * The spec pull request: a draft from the spec branch the factory pushed to, recorded with the workflow its approval
 * starts, and the ticket moved from `spec` to `spec-approval` in the same transaction. In another stage only the one it
 * recorded already is found.
 */
async function openSpecPullRequest(options: HostStepOptions, ticket: Ref, { text: name, then }: { text: string; then: string }): Promise<Opened> {
  return await step(options, ticket, async ({ folder, repo, base }, secrets) => {
    const record = findSpec(options.store, ticket);
    if (record === undefined || record.closed || record.pushedCommit === undefined) {
      throw new Error(`The factory has not pushed the spec of ticket ${ticket.key} of ${ticket.tracker} to its spec branch. No pull request was opened.`);
    }
    const gitHub = gitHubFor(options, record.repo);
    await gitHub.checkToken();
    const stage = () => findTicket(options.store, ticket)?.stage;
    const open = await gitHub.openPullRequest(record.branch, base);
    if (open !== undefined) {
      const { answeredAt, draft: _, ...found } = open;
      if (stage() !== 'spec' && record.thread !== String(open.number)) throw notInSpec(ticket, stage());
      recordSpecPull(options, ticket, { repo: record.repo, number: open.number, at: answeredAt, then });
      const linked = await linkOnIssue(options, ticket, record.repo, open.number);
      removeAgentFile(folder, name);
      return { ...found, created: false, ...linked };
    }
    if (stage() !== 'spec') throw notInSpec(ticket, stage());
    const file = readAgentFile(folder, name);
    const [first = '', ...rest] = file.text.trimStart().split('\n');
    const title = Outgoing.title(first);
    if (title.text === '') throw new Error(`The first line of ${name} has to be the title of the pull request. None was opened.`);
    // Only when the developer asked for it: GitHub then takes their own approval of the spec.
    const configured = readApp(options.layout.config, record.repo);
    const app = configured?.specPullRequests === true ? await appClient(appOptionsFor(options, record.repo, configured.id)) : undefined;
    const text = Outgoing.specPullRequest(rest.join('\n'), repo, ticket, readApprovedLabel(options.layout.config), app !== undefined);
    for (const part of [title, text]) assertNoSecret(secrets, part, name);
    const wanted = { branch: record.branch, base, title, text };
    const made = app === undefined ? await gitHub.createPullRequest({ ...wanted, draft: true }) : await app.createSpecPullRequest(wanted);
    const { answeredAt, draft: _, ...opened } = made;
    recordSpecPull(options, ticket, { repo: record.repo, number: made.number, at: answeredAt, then });
    const linked = await linkOnIssue(options, ticket, record.repo, made.number);
    file.remove();
    return { ...opened, created: true, ...linked };
  });
}

const notInSpec = (ticket: Ref, stage: string | undefined) =>
  new Error(`Ticket ${ticket.key} of ${ticket.tracker} is in ${stage ?? 'no stage'}, and a spec pull request is opened only in spec. None was opened.`);

/** Records the spec pull request as a thread of the ticket and in its spec record, and moves `spec` to `spec-approval`. */
function recordSpecPull({ store }: HostStepOptions, ticket: Ref, { repo, number, at, then }: { repo: string; number: number; at: string | undefined; then: string }): void {
  store.transaction(db => {
    recordThreadIn(db, { tracker: repo, key: String(number) }, ticket, 'pull-request', at ?? secondOf(Date.now()));
    recordSpecPullIn(db, ticket, { thread: String(number), then });
    moveTicketIn(db, ticket, 'spec', 'spec-approval');
  });
}

/**
 * Records the pull request as a thread of the ticket, and moves the ticket from `build` to `review` in the same
 * transaction, unless it is a draft: docs/workflows.md.
 */
function recordPullRequest({ store }: HostStepOptions, ticket: Ref, { repo, number, at, draft }: { repo: string; number: number; at: string | undefined; draft: boolean }): void {
  store.transaction(db => {
    recordThreadIn(db, { tracker: repo, key: String(number) }, ticket, 'pull-request', at ?? secondOf(Date.now()));
    if (!draft) moveTicketIn(db, ticket, 'build', 'review');
  });
}

/** The comment on a spec pull request that the factory closes because the code pull requests `links` are open. */
export const specClosedComment = (...links: string[]): string =>
  `The build is in ${links.join(' and ')}. This spec pull request is closed without a merge, as the factory does with every spec it has built.`;

/**
 * Closes the ticket's spec pull request without a merge once its code pull request is recorded, with one comment that
 * links that one. A spec pull request that is closed on GitHub already gets no comment. Nothing to do without a spec,
 * or for a developer's spec from the terminal, which has no spec pull request. A developer's spec pull request is closed
 * the same way, and its branch, the developer's, stays: this step deletes no branch.
 */
export async function closeSpec(options: HostStepOptions, ticket: Ref): Promise<{ result: 'closed' | 'nothing' }> {
  return await step(options, ticket, async () => {
    const record = findSpec(options.store, ticket);
    if (isTerminalTicket(ticket) || record?.thread === undefined) return { result: 'nothing' };
    const spec = { tracker: record.repo, key: record.thread };
    const all = codePullsOf(options, ticket);
    // Of several repos each that is open. Those of a build that was rejected are closed.
    const several = worktreesOf(options.store, ticket).length > 1 ? all.filter(({ open }) => open) : [];
    const code = several.length > 0 ? several : all.slice(-1);
    if (code.length === 0) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no code pull request recorded, so its spec pull request #${spec.key} stays open.`);
    if (record.closed) return { result: 'nothing' };
    const gitHub = gitHubFor(options, spec.tracker);
    await gitHub.checkToken();
    let result: 'closed' | 'nothing' = 'nothing';
    if ((await gitHub.pullRequest(Number(spec.key))).state === 'open') {
      const fingerprint = new Bun.CryptoHasher('sha256').update(`${spec.tracker} ${spec.key}`).digest('hex');
      // Posted and then claimed: a repeated step finds the comment an earlier try posted without recording it.
      if (!isTicketNoticeSaid(options.store, ticket, 'spec-closed', fingerprint)) {
        await postOnThread(options, ticket, spec, specClosedComment(...code.map(({ tracker, key }) => `https://${tracker}/pull/${key}`)), 'the comment that closes the spec pull request');
        claimTicketNotice(options.store, ticket, 'spec-closed', fingerprint);
      }
      await gitHub.closePullRequest(Number(spec.key));
      result = 'closed';
    }
    options.store.transaction(db => closeSpecIn(db, ticket));
    return { result };
  });
}

/** Posts a comment on the issue of the ticket, or on its open pull request. Nowhere else. */
export async function postComment(options: HostStepOptions, ticket: Ref, { text: name, on }: { text: string; on: 'issue' | 'pull request' }): Promise<{ id: string }> {
  return await step(options, ticket, async ({ folder, repo, branch, base }, secrets) => {
    assertIssue(ticket, on);
    if (on === 'issue' && isJiraTicket(ticket)) {
      const desk = issueDesk(options, ticket);
      const file = readAgentFile(folder, name);
      const id = await postAt(options, ticket, desk, { text: file.text, what: name, secrets });
      file.remove();
      return { id };
    }
    // Of several repos, the oldest pull request that is open.
    const oldest = on === 'pull request' && worktreesOf(options.store, ticket).length > 1 ? codePullsOf(options, ticket).find(({ open }) => open) : undefined;
    const place = on === 'issue' ? repoOf(options.store, ticket) : (oldest?.tracker ?? repo);
    const gitHub = gitHubFor(options, place);
    const poster = await posterFor(options, place);
    // A pull request handed to the factory is its own ticket: its comments go on it, whatever its branch.
    const pull = findPull(options.store, ticket);
    const number = on === 'issue' || pull !== undefined ? Number(ticket.key) : oldest !== undefined ? Number(oldest.key) : (await gitHub.openPullRequest(branch, base))?.number;
    if (number === undefined) throw new Error(`There is no open pull request from ${branch} to ${base} in ${repo}. Nothing was posted.`);
    const file = readAgentFile(folder, name);
    const id = await postText(options, ticket, { gitHub, poster, place, number, text: file.text, what: name, secrets });
    file.remove();
    return { id };
  });
}

/** What the agent of `pr-check` writes for the step `verdict`: docs/workflows.md. */
export interface VerdictFile {
  verdict: Verdict;
  tested: string;
  findings: string;
}

/**
 * Posts the verdict on a pull request handed to the factory, as one plain comment on it, never a review: the factory's
 * line for the verdict, the commit it judged, the workflows of that commit that failed without a failed job, then the
 * agent's text under fixed headings, by the rules for every comment. Those workflows come from GitHub at that moment, never
 * from `ci.json`, which the agent can change. When GitHub gives no answer, nothing is posted.
 * A verdict off the list posts nothing. A repeated step finds the comment that an earlier try posted.
 */
export async function postVerdict(options: HostStepOptions, ticket: Ref, { text: name }: { text: string }): Promise<{ id: string; verdict: Verdict; commit: string }> {
  return await step(options, ticket, async ({ folder, repo, branch }, secrets) => {
    const pull = findPull(options.store, ticket);
    if (pull === undefined) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is no pull request handed to the factory, so it gets no verdict. Nothing was posted.`);
    const file = readAgentFile(folder, name);
    const wanted = verdictOf(file.text, name);
    const submodules = (readProject(options.layout.config, repo)?.submodules ?? []).length > 0;
    // The commit the agent saw: the worktree's, from the factory's own git.
    const commit = await Clone.use(options.layout, repo, options, clone => clone.commitOf(`refs/heads/${branch}`));
    const gitHub = gitHubFor(options, repo);
    const failed = failedWorkflowsText(await readFailedRuns(gitHub, commit));
    const id = await postText(options, ticket, { gitHub, poster: await posterFor(options, repo), place: repo, number: pull.number, text: verdictText(wanted, commit, { failed, fork: pull.fork, submodules }), what: name, secrets });
    file.remove();
    return { id, verdict: wanted.verdict, commit };
  });
}

/**
 * The comment of a verdict. The factory's line comes first, so no agent's text can stand in its place. The factory's other
 * sentences follow the commit, whatever the verdict: `failed` about workflows that failed without a failed job; for a
 * superproject, that its submodules' code was not there; for a fork, that the factory cannot push there.
 */
export const verdictText = ({ verdict, tested, findings }: VerdictFile, commit: string, { failed, fork = false, submodules = false }: { failed?: string | undefined; fork?: boolean; submodules?: boolean } = {}): string =>
  `${VERDICTS[verdict]}\n\nJudged at ${commit.slice(0, 12)}.\n\n${failed !== undefined ? `${failed}\n\n` : ''}${submodules ? `${SUBMODULES_COMMENT}\n\n` : ''}${fork ? `${FORK_COMMENT}\n\n` : ''}### What was tested\n\n${tested.trim() === '' ? 'Nothing was said.' : tested.trim()}\n\n### Findings\n\n${findings.trim() === '' ? 'None.' : findings.trim()}\n`;

/** `verdict.json`, checked: data, with a verdict from the list and nothing else. Says nothing of its content when refused. */
function verdictOf(raw: string, name: string): VerdictFile {
  const wrong = (why: string) => new Error(`${name} ${why}. It has to be {"verdict": "${Object.keys(VERDICTS).join('" | "')}", "tested": "...", "findings": "..."}. Nothing was posted.`);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw wrong('is not JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw wrong('is not an object');
  const { verdict, tested, findings, ...other } = value as Record<string, unknown>;
  if (Object.keys(other).length > 0) throw wrong('has a key other than verdict, tested and findings');
  if (!isVerdict(verdict)) throw wrong('has a verdict that is not on the list. The factory posts only a comment, never a review');
  if (typeof tested !== 'string' || typeof findings !== 'string') throw wrong('has a tested or findings that is not a text');
  return { verdict, tested, findings };
}

/**
 * Posts a text of the factory's on the ticket's issue, as a comment: cleaned by the rules for outgoing text, announced
 * and counted for the circuit breaker, and known by its fingerprint. For a ticket without a worktree, such as one in
 * triage. `what` names the text in a refusal. `uncounted` for the comments of the close stage, posted also when paused.
 */
export async function postOnIssue(options: HostStepOptions, ticket: Ref, text: string, what: string, { uncounted = false }: { uncounted?: boolean } = {}): Promise<{ id: string }> {
  assertIssue(ticket, 'issue');
  if (isJiraTicket(ticket)) return { id: await postAt(options, ticket, issueDesk(options, ticket), { text, what, secrets: [], uncounted }) };
  const repo = repoOf(options.store, ticket);
  return { id: await postText(options, ticket, { gitHub: gitHubFor(options, repo), poster: await posterFor(options, repo), place: repo, number: Number(ticket.key), text, what, secrets: [], uncounted }) };
}

/**
 * The same for a comment that is tried again until it is posted: counted once for `fingerprint`, and not for each try. A try
 * whose answer was lost posts no second one: `postAt` finds the first.
 */
export async function postOnIssueCountedOnce(options: HostStepOptions, ticket: Ref, text: string, what: string, kind: 'text-changed-counted', fingerprint: string): Promise<{ id: string }> {
  assertIssue(ticket, 'issue');
  const counted = countOnce(options.store, ticket, kind, fingerprint, readLimits(options.layout.config));
  if (counted instanceof Paused) throw new Paused(counted.ticket, counted.reason, counted.justNow, await noticePause(options, ticket));
  // Counted before: a pause since then still holds.
  const pause = counted ? undefined : pauseOf(options.store, ticket);
  if (pause !== undefined) throw new Paused(ticket, pause.reason, false);
  return await postOnIssue(options, ticket, text, what, { uncounted: true });
}

/**
 * Posts a text of the factory's on one of the ticket's recorded threads, such as its pull request, as a comment: by the
 * same rules as `postOnIssue`. `uncounted` for the comments of the close stage, which are posted also on a paused ticket.
 */
export async function postOnThread(options: HostStepOptions, ticket: Ref, thread: Ref, text: string, what: string, { uncounted = false }: { uncounted?: boolean } = {}): Promise<{ id: string }> {
  const known = findThread(options.store, thread);
  if (known === undefined || known.ticket.tracker !== ticket.tracker || known.ticket.key !== ticket.key) {
    throw new Error(`#${thread.key} of ${thread.tracker} is not a thread of ticket ${ticket.key}. Nothing was posted.`);
  }
  const poster = await posterFor(options, thread.tracker);
  return { id: await postText(options, ticket, { gitHub: gitHubFor(options, thread.tracker), poster, place: thread.tracker, number: Number(thread.key), text, what, secrets: [], uncounted }) };
}

function assertIssue(ticket: Ref, on: 'issue' | 'pull request'): void {
  if (on === 'issue' && !hasOwnIssue(ticket)) {
    throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is no issue on GitHub or in Jira. There, a comment can only go to its pull request. Nothing was posted.`);
  }
}

/** Whether the ticket is itself an issue, or a pull request, that takes a comment: not a spec from the terminal. */
const hasOwnIssue = ({ tracker, key }: Ref): boolean => /^github\.com\/[^/]+\/[^/]+#[1-9]\d*$/.test(`${tracker}#${key}`) || SITE.test(tracker.toLowerCase());

interface Posting {
  /** Reads, with the developer's token. */
  gitHub: GitHub;
  /** Posts: the developer, or the app of the repo's owner. */
  poster: Poster;
  /** The repo the issue or pull request is in. */
  place: string;
  number: number;
  text: string;
  what: string;
  /** The values that may not be in it: a triage's sandbox holds none. */
  secrets: KnownSecrets;
  /**
   * Not counted, and posted while the ticket is paused: the comments of the close stage, and the replies of a `reply`
   * step, which was counted once.
   */
  uncounted?: boolean | undefined;
  /** Posts it in the thread of this review comment of the pull request `number`, the first of its thread. */
  reply?: number | undefined;
  /** Called in the transaction that records the id of the comment. */
  confirmed?: (() => void) | undefined;
}

/** Where a comment goes: a thread on GitHub, or an issue in Jira. The rest of posting one is the same for both. */
interface Desk {
  /** As the factory announces it and the poller looks for it. */
  thread: Ref;
  /** The account it is posted with, as an announcement holds it: none for the developer's. */
  account?: number | undefined;
  /** The text in the form of that place, and the fingerprint by which the poller knows the comment there. */
  write(raw: string): { text: Outgoing<'text'> | Outgoing<'jira'>; plain: string; fingerprint: string };
  /** The comment that an earlier try posted without recording its id. */
  first(announced: Announcement): Promise<First | undefined>;
  send(raw: string): Promise<{ id: string; review?: string | undefined }>;
}

/** A comment of the factory's from an earlier try. `account`: whose it is, which can be another than who posts now. */
interface First {
  id: string;
  review?: string | undefined;
  account?: number | undefined;
}

function gitHubDesk(options: HostStepOptions, { gitHub, poster, place, number, reply }: Pick<Posting, 'gitHub' | 'poster' | 'place' | 'number' | 'reply'>): Desk {
  return {
    thread: { tracker: place, key: String(number) },
    account: poster.account,
    write: raw => {
      const text = Outgoing.comment(raw, place);
      return { text, plain: text.text, fingerprint: commentFingerprint(text.text) };
    },
    first: async announced => {
      if (reply !== undefined) return await firstReply(options, gitHub, announced, number, reply);
      return await firstPosted(options, gitHub, announced, number);
    },
    send: async raw => {
      const text = Outgoing.comment(raw, place);
      return reply === undefined ? { id: await poster.comment(number, text) } : await poster.reply(number, reply, text);
    },
  };
}

/** The issue of the ticket in Jira: itself, or the one linked to it. From the factory's records, never from a text. */
function issueDesk(options: HostStepOptions, ticket: Ref): Desk {
  const issue = issueOf(options.store, ticket);
  if (issue === undefined) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no issue in Jira recorded. Nothing was posted.`);
  return jiraDesk(options, issue);
}

function jiraDesk(options: HostStepOptions, { site, issueId, key }: JiraIssueRef): Desk {
  const jira = jiraFor(options, site);
  return {
    thread: { tracker: site, key },
    write: raw => {
      const text = Outgoing.jiraComment(raw);
      return { text, plain: markdownOf(text.document), fingerprint: adfFingerprint(text.document) };
    },
    first: async ({ thread, fingerprint }) => {
      const seen = seenUnconfirmed(options.store, thread, fingerprint);
      if (seen !== undefined) return { id: seen };
      const near = nearAnnounced(options, thread, fingerprint);
      if (near === undefined) return undefined;
      const owner = await jira.myself();
      for (const comment of await jira.comments(issueId)) {
        const id = `comment-${comment.id}`;
        if (comment.author?.id !== owner.id || comment.restricted || !near(Date.parse(comment.createdAt)) || adfFingerprint(comment.body) !== fingerprint) continue;
        if (!options.store.transaction(db => isOwnIn(db, thread.tracker, id))) return { id };
      }
      return undefined;
    },
    send: async raw => ({ id: await jira.comment(issueId, Outgoing.jiraComment(raw)) }),
  };
}

/** The part of a comment on GitHub that every comment of the factory's goes through. Returns the comment's id. */
export async function postText(options: HostStepOptions, ticket: Ref, { gitHub, poster, place, number, reply, ...posting }: Posting): Promise<string> {
  return await postAt(options, ticket, gitHubDesk(options, { gitHub, poster, place, number, reply }), posting);
}

/** The same for either place. */
async function postAt(options: HostStepOptions, ticket: Ref, desk: Desk, { text: raw, what, secrets, uncounted = false, confirmed }: Pick<Posting, 'text' | 'what' | 'secrets' | 'uncounted' | 'confirmed'>): Promise<string> {
  const { fingerprint } = checkedText(raw, desk, what, secrets);
  const announced = { ticket, thread: desk.thread, fingerprint, account: desk.account };

  // A repeated step: the first one may have been posted without its id being recorded.
  const first = await desk.first(announced);
  if (first !== undefined) {
    options.store.transaction(() => {
      confirmComment(options.store, { ...announced, account: first.account }, first.id, first.review);
      confirmed?.();
    });
    return first.id;
  }

  // Read at each comment, so that a limit the developer changed counts at once.
  const limits = uncounted ? UNCOUNTED : readLimits(options.layout.config);
  try {
    // Before it is posted: the poller can see it before the answer is here. It counts from here on.
    announceComment(options.store, announced, limits);
  } catch (error) {
    if (!(error instanceof Paused)) throw error;
    const failed = await noticePause(options, ticket, announced.thread);
    throw new Paused(error.ticket, error.reason, error.justNow, failed);
  }
  return await posted(options, desk, announced, raw, confirmed);
}

/** A text as every comment of the factory's is posted: cleaned, and refused when empty, with a secret, or only `approved`. */
function checkedText(raw: string, desk: Pick<Desk, 'write'>, what: string, secrets: KnownSecrets): ReturnType<Desk['write']> {
  const written = desk.write(raw);
  if (written.plain.trim() === '') throw new Error(`${what} is empty. Nothing was posted.`);
  assertNoSecret(secrets, written.text, what);
  // Without an app, the poller would take it for an approval by the developer, whose account the factory then posts with.
  if (isApprovalText(written.plain)) throw new Error(`${what} says only "approved", which would read as an approval of the developer's. Nothing was posted.`);
  return written;
}

/**
 * Posts a comment that was announced, and records its id; a reply with the id of the review GitHub made of it. Withdraws
 * it when GitHub or Jira clearly refused it.
 */
async function posted(options: HostStepOptions, desk: Desk, announced: Announcement, raw: string, confirmed?: () => void): Promise<string> {
  let made: { id: string; review?: string | undefined };
  try {
    made = await desk.send(raw);
  } catch (error) {
    // Or it was never sent. After anything else it can be there, and would then have to be known as the factory's.
    if ((error instanceof GitHubError || error instanceof JiraError) && error.refused) withdrawComment(options.store, announced);
    throw error;
  }
  options.store.transaction(() => {
    confirmComment(options.store, announced, made.id, made.review);
    confirmed?.();
  });
  return made.id;
}

/** Around an open announcement a comment can be the one it was made for: a minute before to five minutes after it. */
const isNear = (created: number, at: string): boolean => created >= Date.parse(at) - UNSURE_BEFORE_MS && created <= Date.parse(at) + UNSURE_AFTER_MS;

/** Whether a time is a minute before to five minutes after an open announcement of this text. Undefined without one. */
function nearAnnounced({ store }: HostStepOptions, thread: Ref, fingerprint: string): ((created: number) => boolean) | undefined {
  const pending = pendingAnnouncements(store, thread, fingerprint);
  return pending.length === 0 ? undefined : created => pending.some(({ at }) => isNear(created, at));
}

/**
 * The same with the author: finds the announcement of this text that a comment by this author at this time can be the one
 * for. The author has to be the account it was made for: an app's, or without one the token's owner. Undefined without any.
 */
async function announcedFor({ store }: HostStepOptions, gitHub: GitHub, thread: Ref, fingerprint: string): Promise<((author: number | undefined, created: number) => PendingAnnouncement | undefined) | undefined> {
  const pending = pendingAnnouncements(store, thread, fingerprint);
  if (pending.length === 0) return undefined;
  const developer = pending.some(({ account }) => account === undefined) ? (await gitHub.tokenOwner()).id : undefined;
  return (author, created) => (author === undefined ? undefined : pending.find(({ at, account }) => (account ?? developer) === author && isNear(created, at)));
}

/**
 * The reply that an earlier try of this step posted in the thread of `to` without recording its ids: from the account
 * it was announced for, with the same text, in that thread, written from a minute before to five minutes after an open
 * announcement of it, and not known as the factory's. At most two calls, only for a repeated step.
 */
async function firstReply(options: HostStepOptions, gitHub: GitHub, { thread, fingerprint }: Announcement, number: number, to: number): Promise<First | undefined> {
  const announced = await announcedFor(options, gitHub, thread, fingerprint);
  if (announced === undefined) return undefined;
  const listed = await gitHub.reviewComments(number);
  if (!listed.modified) return undefined;
  for (const comment of listed.items.map(item => reviewCommentOf(item, number))) {
    const id = ownReviewCommentId(comment.id);
    const by = announced(comment.author?.id, Date.parse(comment.createdAt));
    if (comment.inReplyTo !== to || by === undefined || commentFingerprint(comment.body) !== fingerprint) continue;
    if (!options.store.transaction(db => isOwnIn(db, thread.tracker, id))) return { id, account: by.account, review: comment.review === null ? undefined : ownReviewId(comment.review) };
  }
  return undefined;
}

/** What the agent of a fix run writes for the step `reply`: docs/workflows.md. */
export interface Replies {
  /** `repo` for a ticket with several, and only then: the repo of the review comment. */
  replies: { to: number; repo?: string; text: string }[];
  answer?: string | undefined;
}

export interface RepliesResult {
  /** The ids of what was posted, or found posted by an earlier try: replies, then the answer. */
  posted: string[];
  /** Review comments of the pull request whose thread waits for an answer and got none; also those whose pull request ended during the run. */
  unanswered: number[];
  /** The same with their repos, for a ticket with several. */
  unansweredIn?: { repo: string; id: number }[];
  /** Nothing to post was in the file. */
  nothing?: true;
}

/** An open pull request that a `reply` step may post on, with the review comments of the vouched record in it. */
interface Answerable {
  repo: string;
  number: number;
  gitHub: GitHub;
  poster: Poster;
  all: VouchedReviewComment[];
  /** Those that are not the factory's own, by id. */
  allowed: Map<number, VouchedReviewComment>;
}

/**
 * Posts the agent's replies in the threads of review comments of the ticket's open pull request, or with `spec` of its
 * open spec pull request, and its answer as one comment there. Only to review comments of that pull request in the
 * ticket's vouched record that are not the factory's own; every text is checked before any is posted; the step counts
 * once for the circuit breaker; a repeated step posts nothing twice. For a ticket with several repos each reply names the
 * repo of its comment, and the answer goes to each open pull request with a review or comment that started the run.
 */
export async function postReplies(options: HostStepOptions, ticket: Ref, { text: name, spec = false }: { text: string; spec?: boolean | undefined }): Promise<RepliesResult> {
  return await step(options, ticket, async ({ folder, repo, branch: own, base }, secrets) => {
    const record = spec ? findSpec(options.store, ticket) : undefined;
    if (spec && (record?.thread === undefined || record.closed)) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no open spec pull request. Nothing was posted.`);
    const several = !spec && worktreesOf(options.store, ticket).length > 1;
    const file = readAgentFile(folder, name);
    const wanted = repliesOf(file.text, name, several);
    // From the factory's records: the spec branch, never a branch an agent names.
    const pulls = several ? await openPullsOf(options, ticket) : [await openPullFrom(options, { repo, branch: record?.branch ?? own, base })];
    // From the factory's records, never from a file of the worktree.
    const vouched = readRecord(options, ticket)?.reviewComments ?? [];
    const answerable = pulls.map(({ repo, number, gitHub, poster }): Answerable => {
      const all = vouched.filter(comment => (several ? isIn(comment, { tracker: repo, key: String(number) }) : comment.thread === number));
      return { repo, number, gitHub, poster, all, allowed: new Map(all.filter(({ from }) => from === 'person' || from === 'bot').map(comment => [comment.id, comment])) };
    });
    // One can be merged while the run works, which cancels no run: what the agent answered there is not posted, but named.
    const skipped = several ? wanted.replies.filter(({ to, repo }) => isInEnded(options, ticket, vouched, { id: to, repo: repo! }, pulls)) : [];
    wanted.replies = wanted.replies.filter(reply => !skipped.includes(reply));
    const placeOf = (reply: Replies['replies'][number]) => answerable.find(({ repo, allowed }) => allowed.has(reply.to) && (!several || repo.toLowerCase() === reply.repo!.toLowerCase()));
    const refused = wanted.replies.filter(reply => placeOf(reply) === undefined).map(({ to, repo }) => (several ? `${to} in ${visibleName(repo!)}` : String(to)));
    if (refused.length > 0) {
      const where = answerable.map(({ repo, number }) => (several ? `#${number} of ${repo}` : `#${number}`)).join(', ');
      throw new Error(`${name} names ${refused.length === 1 ? 'a review comment' : 'review comments'} that the factory may not reply to: ${[...new Set(refused)].join(', ')}. Only those of the vouched record on pull request ${where} that are not the factory's own are allowed. Nothing was posted.`);
    }
    // Every text before anything is posted: one refusal posts nothing.
    for (const reply of wanted.replies) checkedText(reply.text, deskOf(options, placeOf(reply)!), `The reply to review comment ${reply.to} in ${name}`, secrets);
    const answer = wanted.answer === undefined || wanted.answer.trim() === '' ? undefined : wanted.answer;
    const answerOn = answer === undefined ? [] : several ? askedOn(options, ticket, answerable) : answerable;
    for (const at of answerOn) checkedText(answer!, deskOf(options, at), `The answer in ${name}`, secrets);
    const roots = new Map(answerable.map(at => [at, new Set<number>()]));
    const unanswered = (): Pick<RepliesResult, 'unanswered' | 'unansweredIn'> => {
      const left = answerable.flatMap(at => waiting(at.all).filter(root => !roots.get(at)!.has(root)).map(id => ({ repo: at.repo, id })));
      left.push(...skipped.map(({ to, repo }) => ({ repo: repo!, id: to })));
      return { unanswered: left.map(({ id }) => id), ...(several && { unansweredIn: left }) };
    };
    if (wanted.replies.length === 0 && answer === undefined) {
      file.remove();
      return { posted: [], ...unanswered(), nothing: true };
    }
    // Once per run and content of the file, which stays until the step succeeds: a repeated step is not counted again,
    // and a later run that writes the same file is a new step.
    const run = latestRun(options.store, ticket)?.id ?? 0;
    const counted = countRepliesStep(options.store, ticket, commentFingerprint(`run ${run}\n${file.text}`), readLimits(options.layout.config));
    if (counted instanceof Paused) {
      const failed = await noticePause(options, ticket, { tracker: answerable[0]!.repo, key: String(answerable[0]!.number) });
      throw new Paused(counted.ticket, counted.reason, counted.justNow, failed);
    }
    // Counted before, by a try that was killed: a pause since then still holds.
    const pause = counted ? undefined : pauseOf(options.store, ticket);
    if (pause !== undefined) throw new Paused(ticket, pause.reason, false);
    // A repeated step: what the earlier try posted and recorded is not posted again.
    const before = new Map<Answerable, Awaited<ReturnType<typeof postedBefore>>>();
    if (!counted) for (const at of answerable) before.set(at, await postedBefore(options, at.gitHub, at.repo, at.number));
    const ids: string[] = [];
    const post = async (at: Answerable, text: string, what: string, reply?: number) => {
      const found = before.get(at)?.take(reply, Outgoing.comment(text, at.repo).text);
      ids.push(found ?? (await postText(options, ticket, { gitHub: at.gitHub, poster: at.poster, place: at.repo, number: at.number, text, what, secrets, uncounted: true, reply })));
    };
    for (const reply of wanted.replies) {
      const at = placeOf(reply)!;
      // GitHub takes replies to the first comment of a thread only.
      const root = at.allowed.get(reply.to)!.inReplyTo ?? reply.to;
      roots.get(at)!.add(root);
      await post(at, reply.text, `The reply to review comment ${reply.to} in ${name}`, root);
    }
    for (const at of answerOn) await post(at, answer!, `The answer in ${name}`);
    file.remove();
    return { posted: ids, ...unanswered() };
  });
}

const deskOf = (options: HostStepOptions, { gitHub, poster, repo, number }: Answerable): Desk => gitHubDesk(options, { gitHub, poster, place: repo, number });

type OpenPull = Pick<Answerable, 'repo' | 'number' | 'gitHub' | 'poster'>;

async function openPullFrom(options: HostStepOptions, { repo, branch, base }: { repo: string; branch: string; base: string }): Promise<OpenPull> {
  const gitHub = gitHubFor(options, repo);
  const poster = await posterFor(options, repo);
  const open = await gitHub.openPullRequest(branch, base);
  if (open === undefined) throw new Error(`There is no open pull request from ${branch} to ${base} in ${repo}. Nothing was posted.`);
  return { repo, number: open.number, gitHub, poster };
}

/** The recorded pull requests of a ticket with several repos that are open on GitHub now, the oldest first. */
async function openPullsOf(options: HostStepOptions, ticket: Ref): Promise<OpenPull[]> {
  const found: OpenPull[] = [];
  for (const { tracker: repo, key } of codePullsOf(options, ticket).filter(({ open }) => open)) {
    const gitHub = gitHubFor(options, repo);
    const poster = await posterFor(options, repo);
    if ((await gitHub.pullRequest(Number(key))).state === 'open') found.push({ repo, number: Number(key), gitHub, poster });
  }
  if (found.length === 0) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no open pull request. Nothing was posted.`);
  return found;
}

/** Whether a review comment that may be answered is in a code pull request of the ticket that ended during the run. `open`: those that did not. */
function isInEnded(options: HostStepOptions, ticket: Ref, vouched: readonly VouchedReviewComment[], { id, repo }: { id: number; repo: string }, open: readonly OpenPull[]): boolean {
  const comment = vouched.find(one => one.id === id && (one.from === 'person' || one.from === 'bot') && one.repo?.toLowerCase() === repo.toLowerCase());
  if (comment === undefined || open.some(pull => isIn(comment, { tracker: pull.repo, key: String(pull.number) }))) return false;
  const pull = codePullsOf(options, ticket).find(one => isIn(comment, one));
  return pull !== undefined && endedMeanwhile(options, ticket, pull);
}

/** Those with a review or comment that the ticket's latest run was started for, or else the oldest. */
function askedOn(options: HostStepOptions, ticket: Ref, pulls: readonly Answerable[]): Answerable[] {
  const run = latestRun(options.store, ticket);
  const events = run === undefined ? [] : coveredBy(options.store, ticket, run).filter(({ kind }) => kind === 'review' || kind === 'comment');
  const asked = pulls.filter(({ repo, number }) => events.some(({ tracker, thread }) => thread === String(number) && tracker.toLowerCase() === repo.toLowerCase()));
  return asked.length > 0 ? asked : pulls.slice(0, 1);
}

/**
 * The replies and comments on the pull request that are known as the factory's, by their thread and fingerprint, for
 * a step repeated with the same file. `take` gives each once: two equal replies in a thread are two. The same file of a
 * later run would find the earlier one's replies too, and post again only what is not there.
 */
async function postedBefore(options: HostStepOptions, gitHub: GitHub, repo: string, number: number) {
  const found: { root: number | undefined; fingerprint: string; id: string }[] = [];
  const own = (id: string) => options.store.transaction(db => isOwnIn(db, repo, id));
  const replies = await gitHub.reviewComments(number);
  for (const comment of replies.modified ? replies.items.map(item => reviewCommentOf(item, number)) : []) {
    const id = ownReviewCommentId(comment.id);
    if (comment.inReplyTo !== null && own(id)) found.push({ root: comment.inReplyTo, fingerprint: commentFingerprint(comment.body), id });
  }
  const comments = await gitHub.list(`/issues/${number}/comments?per_page=100`);
  for (const comment of comments.modified ? comments.items.map(item => commentOf(item, number)) : []) {
    const id = ownCommentId(comment.id);
    if (own(id)) found.push({ root: undefined, fingerprint: commentFingerprint(comment.body), id });
  }
  return {
    take(root: number | undefined, text: string): string | undefined {
      const at = found.findIndex(item => item.root === root && item.fingerprint === commentFingerprint(text));
      return at === -1 ? undefined : found.splice(at, 1)[0]!.id;
    },
  };
}

/** The first comments of the threads whose latest comment is not the factory's: they wait for an answer. */
function waiting(comments: readonly VouchedReviewComment[]): number[] {
  const latest = new Map<number, VouchedReviewComment>();
  for (const comment of comments) {
    const root = comment.inReplyTo ?? comment.id;
    const known = latest.get(root);
    if (known === undefined || comment.createdAt > known.createdAt || (comment.createdAt === known.createdAt && comment.id > known.id)) latest.set(root, comment);
  }
  return [...latest].filter(([, comment]) => comment.from === 'person' || comment.from === 'bot').map(([root]) => root).sort((a, b) => a - b);
}

/** `replies.json`, checked: data, never an argument, an address or a path. Says nothing of its content when refused. */
function repliesOf(raw: string, name: string, several: boolean): Replies {
  const wrong = (why: string) => new Error(`${name} ${why}. It has to be {"replies": [{"to": <id of a review comment>, ${several ? '"repo": "<its repo>", ' : ''}"text": "..."}], "answer": "..."}. Nothing was posted.`);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw wrong('is not JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw wrong('is not an object');
  const { replies, answer, ...other } = value as Record<string, unknown>;
  if (Object.keys(other).length > 0) throw wrong('has a key other than replies and answer');
  if (!Array.isArray(replies)) throw wrong('has no list of replies');
  if (answer !== undefined && typeof answer !== 'string') throw wrong('has an answer that is not a text');
  const checked = replies.map((reply: unknown) => {
    if (typeof reply !== 'object' || reply === null || Array.isArray(reply)) throw wrong('has a reply that is not an object');
    const { to, text, repo, ...more } = reply as Record<string, unknown>;
    if (Object.keys(more).length > 0 || (!several && repo !== undefined)) throw wrong(`has a reply with a key other than ${several ? 'to, repo' : 'to'} and text`);
    if (typeof to !== 'number' || !Number.isSafeInteger(to) || to < 1) throw wrong('has a reply whose "to" is not the id of a review comment');
    if (typeof text !== 'string') throw wrong('has a reply whose text is not a text');
    if (!several) return { to, text };
    if (typeof repo !== 'string' || repo.trim() === '') throw wrong(`has a reply to ${to} that names no repo, and the ticket has several`);
    return { to, repo: repo.trim(), text };
  });
  return { replies: checked, ...(answer !== undefined && { answer }) };
}

/**
 * The comment that an earlier try of this step posted without recording its id. Either the poller recognised it by its
 * fingerprint meanwhile, or the same text was announced in the thread and neither confirmed nor withdrawn: then it is a
 * comment with that fingerprint from the account that announcement was made for, created from a minute before to five
 * minutes after it, as for the poller's unsure window, and not known as the factory's already. At most two calls, only
 * for a repeated step.
 */
async function firstPosted(options: HostStepOptions, gitHub: GitHub, { thread, fingerprint }: Announcement, number: number): Promise<First | undefined> {
  const seen = seenUnconfirmed(options.store, thread, fingerprint);
  if (seen !== undefined) return { id: seen };
  const announced = await announcedFor(options, gitHub, thread, fingerprint);
  if (announced === undefined) return undefined;
  const listed = await gitHub.list(`/issues/${number}/comments?per_page=100`);
  if (!listed.modified) return undefined;
  for (const comment of listed.items.map(item => commentOf(item, number))) {
    const id = `comment-${comment.id}`;
    const by = announced(comment.author?.id, Date.parse(comment.createdAt));
    if (by === undefined || commentFingerprint(comment.body) !== fingerprint) continue;
    // One that is known by its id is another comment of the factory's, with the same text.
    if (!options.store.transaction(db => isOwnIn(db, thread.tracker, id))) return { id, account: by.account };
  }
  return undefined;
}

/**
 * Moves the ticket to the status names of the moment, never backwards: on each GitHub Project that its issue or pull
 * request is on, and its issue in Jira, its own or the one linked to it. Which one comes from the factory's records, and
 * the names from the machine configuration: nothing of the worktree or of an agent. Posts no comment but the one that an issue in
 * Jira gets when its workflow offers no way. Throws when a call fails; what was moved before stays moved.
 */
export async function moveStatus(options: HostStepOptions, ticket: Ref, moment: Moment): Promise<StatusResult> {
  const result = await step(options, ticket, async () => await moveInJira(options, ticket, moment, isJiraTicket(ticket) ? undefined : await moveOnProjects(options, ticket, moment)));
  // Whatever was found there: the factory's own stage follows the moment. Only after the moves did not fail. A story
  // starts its build after the approval of its spec. A pull request handed to the factory opens no pull request, so its
  // ticket reaches review here.
  if (moment === 'started') options.store.transaction(db => moveTicketIn(db, ticket, 'spec', 'build') || moveTicketIn(db, ticket, 'spec-approval', 'build'));
  // A developer's spec reaches it here too, also from the terminal, when its pull request did not move it.
  const reaches = findPull(options.store, ticket) !== undefined || isDeveloperSpec(findSpec(options.store, ticket)) || isTerminalTicket(ticket);
  if (moment === 'review' && reaches) options.store.transaction(db => moveTicketIn(db, ticket, 'build', 'review'));
  return result;
}

/** The ticket's issue in Jira, when it has one, added to what was done on GitHub's Projects. */
async function moveInJira(options: HostStepOptions, ticket: Ref, moment: Moment, onProjects: StatusResult | undefined): Promise<StatusResult> {
  const result = onProjects ?? { moment, ticket: `${ticket.tracker}/${ticket.key}`, looked: [], projects: [], unseen: 0, more: false };
  const issue = issueOf(options.store, ticket);
  if (issue === undefined) return onProjects === undefined ? { ...result, nothing: 'no-issue' } : result;
  // Those of the project the ticket is in, also for an issue that is linked to work on GitHub.
  const names = readStatusNames(options.layout.config, placeOf(ticket));
  if (names[moment].length === 0) return { ...result, nothing: 'off' };
  const { move, tell } = await moveIssue(jiraFor(options, issue.site), issue, moment, names);
  if (tell !== undefined) {
    const fingerprint = new Bun.CryptoHasher('sha256').update(moment).digest('hex');
    // Posted and then claimed: a repeated step finds the comment an earlier try posted without recording it.
    if (!isTicketNoticeSaid(options.store, ticket, 'no-transition', fingerprint)) {
      await postAt(options, ticket, jiraDesk(options, issue), { text: tell, what: 'the comment that the issue was not moved', secrets: [] });
      claimTicketNotice(options.store, ticket, 'no-transition', fingerprint);
    }
  }
  const { nothing: _, ...rest } = result;
  return { ...rest, looked: names[moment], issue: move };
}

async function moveOnProjects(options: HostStepOptions, ticket: Ref, moment: Moment): Promise<StatusResult> {
  // An issue or a pull request on GitHub. A pull request handed to the factory is a ticket with the same kind of key; the
  // poller records which it is.
  const onGitHub = hasOwnIssue(ticket);
  const thread = findThread(options.store, ticket);
  const ownPull = thread?.kind === 'pull-request' && thread.ticket.tracker === ticket.tracker && thread.ticket.key === ticket.key;
  // A developer's spec on GitHub is its spec pull request: its own items move, never those of the code or of an issue.
  const kind = findPull(options.store, ticket) !== undefined || ownPull || isDeveloperSpec(findSpec(options.store, ticket)) ? 'pull-request' : 'issue';
  const result: StatusResult = { moment, ticket: `${ticket.tracker}#${ticket.key}`, looked: [], projects: [], unseen: 0, more: false };
  // A developer's spec from the terminal has no issue and no Project item.
  if (isTerminalTicket(ticket)) return { ...result, nothing: 'no-issue' };
  if (!onGitHub) return { ...result, nothing: 'not-an-issue' };
  // Read at each move, so that a change counts from the next one. A mistake in the file throws before anything is sent.
  const repo = repoOf(options.store, ticket);
  const looked = readStatusNames(options.layout.config, repo)[moment];
  if (looked.length === 0) return { ...result, nothing: 'off' };
  const gitHub = gitHubFor(options, repo);
  await gitHub.checkToken();
  const number = Number(ticket.key);
  const own = repo.slice('github.com/'.length).toLowerCase();
  const found = kind === 'pull-request' ? await gitHub.pullRequestProjects(number) : await gitHub.issueProjects(number);
  if (found === undefined) return { ...result, looked, nothing: 'not-an-issue' };
  const { items, unseen, more, refused } = found;
  const projects: ProjectResult[] = [];
  for (const item of items) {
    const shown = { title: visible(item.project.title), url: visible(item.project.url) };
    // Only the ticket's own issue or pull request, whatever GitHub's answer holds.
    if (item.content?.number !== number || item.content.repo.toLowerCase() !== own || item.content.kind !== kind) {
      projects.push({ ...shown, result: 'other-issue' });
      continue;
    }
    const decision = decide(item.field, item.current, looked);
    if (decision.result !== 'move') {
      projects.push({ ...shown, result: decision.result, ...('from' in decision && { from: visible(decision.from) }) });
      continue;
    }
    try {
      await gitHub.moveItem({ project: item.project.id, item: item.id, field: item.field!.id, option: decision.to.id });
    } catch (error) {
      // The same error, so that what it says of a refusal or a wait stays.
      if (error instanceof Error) error.message = `On the Project ${shown.title} (${shown.url}): ${error.message}`;
      throw error;
    }
    projects.push({ ...shown, result: 'moved', ...(decision.from !== undefined && { from: visible(decision.from) }), to: visible(decision.to.name) });
  }
  return { ...result, looked, projects, unseen, more, ...(refused !== undefined && { refused }), ...(projects.length === 0 && { nothing: 'no-project' as const }) };
}

/**
 * Posts the notice of a ticket's pause, once per pause: fixed text of the factory, on the ticket's issue, or for a
 * ticket that is no issue on GitHub or in Jira, on the thread it was going to post in. Says why when it was not posted, and
 * returns undefined when it was, or when it was posted or claimed before. For piece 12 too, whose check before a run
 * can pause a ticket.
 */
export async function noticePause(options: HostStepOptions, ticket: Ref, otherwise?: Ref): Promise<string | undefined> {
  const pause = pauseOf(options.store, ticket);
  if (pause === undefined || pause.noticed) return undefined;
  const thread = hasOwnIssue(ticket) ? ticket : otherwise;
  if (thread === undefined) return !claimNotice(options.store, ticket) ? undefined : 'There was no issue or pull request to post the notice of the pause on.';
  try {
    const desk = isJiraTicket(thread) ? issueDesk(options, ticket) : gitHubDesk(options, { gitHub: gitHubFor(options, thread.tracker), poster: await posterFor(options, thread.tracker), place: thread.tracker, number: Number(thread.key) });
    // Only now: a check that failed before anything was sent leaves the notice to the next try.
    if (!claimNotice(options.store, ticket)) return undefined;
    const text = noticeText(ticket, pause.reason);
    const announced = { ticket, thread, fingerprint: desk.write(text).fingerprint, account: desk.account };
    announceComment(options.store, announced, UNCOUNTED);
    await posted(options, desk, announced, text);
    return undefined;
  } catch (error) {
    return `The notice of the pause could not be posted on ${isJiraTicket(thread) ? '' : '#'}${thread.key}: ${(error as Error).message}`;
  }
}

/** The notice of a pause. It names the ticket as `wozka resume` takes it, and holds nothing of an agent or of GitHub. */
export const noticeText = ({ tracker, key }: Ref, reason: 'runs' | 'comments'): string =>
  `The Willy Wozka software factory paused its work on this ticket: it ${reason === 'runs' ? 'started more runs for it' : 'posted more comments here'} than it allows in an hour or a day. ` +
  `Nothing more happens until the developer runs \`wozka resume ${tracker}/${key}\` on their machine.`;

/** No agent works on the ticket meanwhile, and every value that one could have seen is known. */
async function step<T>(options: HostStepOptions, ticket: Ref, work: (place: Work, secrets: KnownSecrets) => Promise<T>): Promise<T> {
  return await withWork(options, ticket, async place => work(place, await secretsIn(place.secrets, options.keychain ?? storedSecrets(credentialStore(options.layout)))), { waitMs: options.patienceMs });
}

/** The client of GitHub's API for a repo, with the token that the developer stored unless the options give others. */
export const gitHubFor = ({ layout, tokens = storedTokens(credentialStore(layout)), signal, address }: HostStepOptions, repo: string): GitHub => new GitHub({ repo, tokens, signal, address });

const appOptionsFor = (options: HostStepOptions, repo: string, id: number): AppOptions => ({ repo, id, keys: options.appKeys ?? storedAppKeys(credentialStore(options.layout)), tokens: options.tokens ?? storedTokens(credentialStore(options.layout)), signal: options.signal, address: options.address });

/**
 * Who posts in a repo: the GitHub App that the machine configuration names for its owner, or the developer. The only
 * place that decides it. The developer's token is checked in both cases, because it reads the thread and looks up the
 * app. With an app that cannot be used it throws: nothing is ever posted under the developer's account in its place.
 */
export async function posterFor(options: HostStepOptions, repo: string): Promise<Poster> {
  const app = readApp(options.layout.config, repo);
  await gitHubFor(options, repo).checkToken();
  if (app !== undefined) return (await appClient(appOptionsFor(options, repo, app.id))).poster;
  const { tokens = storedTokens(credentialStore(options.layout)), signal, address } = options;
  return developerPoster({ repo, tokens, signal, address });
}

/** The app that posts in a repo, once it is known that it can. Undefined when the developer does. Throws with what to do when it cannot. */
export async function checkAppOf(options: HostStepOptions, repo: string): Promise<InstalledApp | undefined> {
  const app = readApp(options.layout.config, repo);
  return app === undefined ? undefined : await findApp(appOptionsFor(options, repo, app.id));
}
