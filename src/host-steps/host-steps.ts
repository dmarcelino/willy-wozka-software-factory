import { type Moment, readLimits, readStatusNames } from '../config/machine.ts';
import { commentFingerprint, GitHub, GitHubError, type PullRequest, secondOf } from '../github/api.ts';
import { keychainTokens } from '../github/token.ts';
import type { Author } from '../git.ts';
import { macKeychain } from '../keychain.ts';
import { type AgentFile, MissingFile, readAgentFile, removeAgentFile } from '../outgoing/agent-file.ts';
import { assertNoSecret, type KnownSecrets, secretsIn } from '../outgoing/secrets.ts';
import { Outgoing } from '../outgoing/text.ts';
import { type SandboxOptions, updateWithin, type Work, withWork } from '../sandbox/ticket-sandbox.ts';
import { commentOf } from '../poller/items.ts';
import { isApprovalText, UNSURE_AFTER_MS, UNSURE_BEFORE_MS } from '../poller/rules.ts';
import { claimNotice, Paused, pauseOf } from '../state/breaker.ts';
import { type Announcement, announceComment, confirmComment, isOwnIn, pendingAnnouncements, seenUnconfirmed, withdrawComment } from '../state/comments.ts';
import { findThread, recordThreadIn } from '../state/threads.ts';
import { moveTicket, moveTicketIn, type Ref } from '../state/tickets.ts';
import { CHANGE_FILE, CONFLICT_FILE, writeInputFile } from '../work/input.ts';
import { Clone } from '../worktree/clone.ts';
import { type CommitResult, commitWorktree, hasChanges, mergeIsWaiting } from '../worktree/commit.ts';
import { type PushResult, pushWorktree } from '../worktree/push.ts';
import { visible } from '../visible.ts';
import { decide, type ProjectResult, type StatusResult } from './status.ts';

// The only ways in which the work of an agent leaves this machine: docs/github.md. Each step is for a ticket. Where it
// goes comes from the factory's records, and text only from a file that the workflow names.

export interface HostStepOptions extends SandboxOptions {
  /** Only tests take another server for GitHub's API. */
  address?: string | undefined;
  /** How long to wait for another step of the ticket. By default as long as a step can take. */
  patienceMs?: number | undefined;
}

/** Commits what changed in the worktree. The text holds the message. */
export async function commitWork(options: HostStepOptions, ticket: Ref, { author, text: name }: { author: Author; text: string }): Promise<CommitResult> {
  return await step(options, ticket, async ({ folder, branch, base }, secrets) => {
    let file: AgentFile | undefined;
    try {
      file = readAgentFile(folder, name);
    } catch (error) {
      if (!(error instanceof MissingFile)) throw error;
      // Gone with the commit, when the step was killed at its very end and is repeated.
      if (!(await hasChanges({ ...options, onStep: undefined }, ticket))) return { result: 'nothing' };
      // A merge that waits has a message of the factory's when the agent wrote none.
      if (!mergeIsWaiting(options.store, ticket)) throw error;
    }
    const message = Outgoing.message(file?.text ?? `Merge branch '${base}' into ${branch}`);
    assertNoSecret(secrets, message, name);
    const result = await commitWorktree({ ...options, onStep: undefined }, ticket, { author, message, secrets });
    file?.remove();
    return result;
  });
}

/** What the step `update` prints. `files` only for a conflict, which then waits in the worktree for an agent. */
export interface UpdateStepResult {
  result: 'current' | 'updated' | 'conflict';
  files?: string[] | undefined;
}

/** The change of a ticket against its base is cut at this many bytes, with a note. */
export const CHANGE_BYTES = 1_000_000;

/**
 * Merges the latest base branch into the ticket's branch, and leaves a conflict in the worktree for an agent. Then writes
 * the ticket's change against that base into `.wozka/in/`, and on a conflict the conflicting files: docs/workflows.md.
 * Takes no text of an agent's. Throws a `NotApproved` when the merge brought content the developer has not approved.
 */
export async function updateWork(options: HostStepOptions, ticket: Ref, { author }: { author: Author }): Promise<UpdateStepResult> {
  return await step(options, ticket, async ({ folder, repo, branch, base }) => {
    await gitHubFor(options, repo).checkToken();
    const update = await updateWithin(options, ticket, author, { leaveConflict: true });
    const change = await Clone.use(options.layout, repo, options, async clone => {
      const [theirs, ours] = [await clone.fetched(base), await clone.commitOf(`refs/heads/${branch}`)];
      // The factory's own git, from its clone: no program of the repo's runs for a diff.
      return await clone.git.text(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--binary', `${theirs}...${ours}`]);
    });
    const cut = Buffer.byteLength(change) > CHANGE_BYTES;
    writeInputFile(folder, CHANGE_FILE, cut ? `${Buffer.from(change).subarray(0, CHANGE_BYTES).toString('utf8')}\n\n[The change was cut at ${CHANGE_BYTES} bytes.]\n` : change);
    if (update.result !== 'conflict') return { result: update.result };
    writeInputFile(folder, CONFLICT_FILE, `${JSON.stringify({ files: update.files }, null, 2)}\n`);
    return { result: 'conflict', files: update.files };
  });
}

/** Pushes the commits of the ticket to its branch. With `moved`, GitHub has commits there that are not here, and nothing was pushed. */
export async function pushWork(options: HostStepOptions, ticket: Ref): Promise<PushResult> {
  return await step(options, ticket, async ({ repo }, secrets) => {
    await gitHubFor(options, repo).checkToken();
    return await pushWorktree(options, ticket, secrets);
  });
}

export interface Opened extends PullRequest {
  /** False when there was one already. That one is as it was. */
  created: boolean;
}

/** Opens the pull request of the ticket. The first line of the text is its title. */
export async function openPullRequest(options: HostStepOptions, ticket: Ref, { text: name, draft = false }: { text: string; draft?: boolean | undefined }): Promise<Opened> {
  return await step(options, ticket, async ({ folder, repo, branch, base }, secrets) => {
    const gitHub = gitHubFor(options, repo);
    await gitHub.checkToken();
    const open = await gitHub.openPullRequest(branch, base);
    // Before the text is read: it is gone when the step was killed at its very end and is repeated.
    if (open !== undefined) {
      const { answeredAt, draft: _, ...found } = open;
      // From GitHub's time of this answer on: what happened in it before starts nothing.
      recordPullRequest(options, ticket, { repo, number: open.number, at: answeredAt, draft: open.draft === true });
      removeAgentFile(folder, name);
      return { ...found, created: false };
    }
    const file = readAgentFile(folder, name);
    const [first = '', ...rest] = file.text.trimStart().split('\n');
    const title = Outgoing.title(first);
    if (title.text === '') throw new Error(`The first line of ${name} has to be the title of the pull request. None was opened.`);
    const text = Outgoing.pullRequest(rest.join('\n'), repo, ticket);
    for (const part of [title, text]) assertNoSecret(secrets, part, name);
    const made = await gitHub.createPullRequest({ branch, base, title, text, draft });
    // So that the poller follows its comments, reviews, merge and close. Killed before this, the repeated step finds it.
    const { answeredAt, draft: _, ...opened } = made;
    recordPullRequest(options, ticket, { repo, number: made.number, at: answeredAt, draft });
    file.remove();
    return { ...opened, created: true };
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

/** Posts a comment on the issue of the ticket, or on its open pull request. Nowhere else. */
export async function postComment(options: HostStepOptions, ticket: Ref, { text: name, on }: { text: string; on: 'issue' | 'pull request' }): Promise<{ id: string }> {
  return await step(options, ticket, async ({ folder, repo, branch, base }, secrets) => {
    assertIssue(ticket, on);
    const place = on === 'issue' ? ticket.tracker : repo;
    const gitHub = gitHubFor(options, place);
    await gitHub.checkToken();
    const number = on === 'issue' ? Number(ticket.key) : (await gitHub.openPullRequest(branch, base))?.number;
    if (number === undefined) throw new Error(`There is no open pull request from ${branch} to ${base} in ${repo}. Nothing was posted.`);
    const file = readAgentFile(folder, name);
    const id = await postText(options, ticket, { gitHub, place, number, text: file.text, what: name, secrets });
    file.remove();
    return { id };
  });
}

/**
 * Posts a text of the factory's on the ticket's issue, as a comment: cleaned by the rules for outgoing text, announced
 * and counted for the circuit breaker, and known by its fingerprint. For a ticket without a worktree, such as one in
 * triage. `what` names the text in a refusal.
 */
export async function postOnIssue(options: HostStepOptions, ticket: Ref, text: string, what: string): Promise<{ id: string }> {
  assertIssue(ticket, 'issue');
  const gitHub = gitHubFor(options, ticket.tracker);
  await gitHub.checkToken();
  return { id: await postText(options, ticket, { gitHub, place: ticket.tracker, number: Number(ticket.key), text, what, secrets: [] }) };
}

function assertIssue(ticket: Ref, on: 'issue' | 'pull request'): void {
  if (on === 'issue' && !/^github\.com\/.+#[1-9]\d*$/.test(`${ticket.tracker}#${ticket.key}`)) {
    throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is no issue on GitHub. There, a comment can only go to its pull request. Nothing was posted.`);
  }
}

interface Posting {
  gitHub: GitHub;
  /** The repo the issue or pull request is in. */
  place: string;
  number: number;
  text: string;
  what: string;
  /** The values that may not be in it: a triage's sandbox holds none. */
  secrets: KnownSecrets;
}

/** The part of a comment that every comment of the factory's goes through. Returns the comment's id. */
async function postText(options: HostStepOptions, ticket: Ref, { gitHub, place, number, text: raw, what, secrets }: Posting): Promise<string> {
  const text = Outgoing.comment(raw, place);
  if (text.text === '') throw new Error(`${what} is empty. Nothing was posted.`);
  assertNoSecret(secrets, text, what);
  // The poller would take it for an approval by the developer, whose account the factory posts with.
  if (isApprovalText(text.text)) throw new Error(`${what} says only "approved", which would read as an approval of the developer's. Nothing was posted.`);
  const announced = { ticket, thread: { tracker: place, key: String(number) }, fingerprint: commentFingerprint(text.text) };

  // A repeated step: the first one may have been posted without its id being recorded.
  const first = await firstPosted(options, gitHub, announced, number);
  if (first !== undefined) {
    confirmComment(options.store, announced, first);
    return first;
  }

  // Read at each comment, so that a limit the developer changed counts at once.
  const limits = readLimits(options.layout.config);
  try {
    // Before it is posted: the poller can see it before the answer is here. It counts from here on.
    announceComment(options.store, announced, limits);
  } catch (error) {
    if (!(error instanceof Paused)) throw error;
    const failed = await noticePause(options, ticket, announced.thread);
    throw new Paused(error.ticket, error.reason, error.justNow, failed);
  }
  return await posted(options, gitHub, announced, number, text);
}

/** Posts a comment that was announced, and records its id. Withdraws it when GitHub clearly refused it. */
async function posted(options: HostStepOptions, gitHub: GitHub, announced: Announcement, number: number, text: Outgoing<'text'>): Promise<string> {
  let id: string;
  try {
    id = await gitHub.comment(number, text);
  } catch (error) {
    // Or it was never sent. After anything else it can be there, and would then have to be known as the factory's.
    if (error instanceof GitHubError && error.refused) withdrawComment(options.store, announced);
    throw error;
  }
  confirmComment(options.store, announced, id);
  return id;
}

/**
 * The comment that an earlier try of this step posted without recording its id. Either the poller recognised it by its
 * fingerprint meanwhile, or the same text was announced in the thread and neither confirmed nor withdrawn: then it is a
 * comment from the token owner's account with that fingerprint, created from a minute before to five minutes after
 * such an announcement, as for the poller's unsure window, and not known as the factory's already. Two calls, only for
 * a repeated step.
 */
async function firstPosted(options: HostStepOptions, gitHub: GitHub, { thread, fingerprint }: Announcement, number: number): Promise<string | undefined> {
  const seen = seenUnconfirmed(options.store, thread, fingerprint);
  if (seen !== undefined) return seen;
  const pending = pendingAnnouncements(options.store, thread, fingerprint).map(at => Date.parse(at));
  if (pending.length === 0) return undefined;
  const owner = await gitHub.tokenOwner();
  const listed = await gitHub.list(`/issues/${number}/comments?per_page=100`);
  if (!listed.modified) return undefined;
  const near = (created: number) => pending.some(at => created >= at - UNSURE_BEFORE_MS && created <= at + UNSURE_AFTER_MS);
  for (const comment of listed.items.map(item => commentOf(item, number))) {
    const id = `comment-${comment.id}`;
    if (comment.author?.id !== owner.id || !near(Date.parse(comment.createdAt)) || commentFingerprint(comment.body) !== fingerprint) continue;
    // One that is known by its id is another comment of the factory's, with the same text.
    if (!options.store.transaction(db => isOwnIn(db, thread.tracker, id))) return id;
  }
  return undefined;
}

/**
 * Moves the Status of the ticket's issue on each GitHub Project it is on to the names of the moment, never backwards.
 * Which issue comes from the factory's records, and the names from the machine configuration: nothing of the worktree
 * or of an agent. Posts no comment. Throws when a call fails; what was moved before stays moved.
 */
export async function moveStatus(options: HostStepOptions, ticket: Ref, moment: Moment): Promise<StatusResult> {
  const result = await moveOnProjects(options, ticket, moment);
  // Whatever the Projects had: the factory's own stage follows the moment. Only after the moves did not fail.
  if (moment === 'started') moveTicket(options.store, ticket, 'spec', 'build');
  return result;
}

async function moveOnProjects(options: HostStepOptions, ticket: Ref, moment: Moment): Promise<StatusResult> {
  return await step(options, ticket, async () => {
    // A pull request handed to the factory is a ticket with the same kind of key; the poller records which it is.
    const issue = /^github\.com\/[^/]+\/[^/]+$/.test(ticket.tracker) && /^[1-9]\d*$/.test(ticket.key) && findThread(options.store, ticket)?.kind !== 'pull-request';
    const result: StatusResult = { moment, ticket: `${ticket.tracker}#${ticket.key}`, looked: [], projects: [], unseen: 0, more: false };
    if (!issue) return { ...result, nothing: 'not-an-issue' };
    // Read at each move, so that a change counts from the next one. A mistake in the file throws before anything is sent.
    const looked = readStatusNames(options.layout.config, ticket.tracker)[moment];
    if (looked.length === 0) return { ...result, nothing: 'off' };
    const gitHub = gitHubFor(options, ticket.tracker);
    await gitHub.checkToken();
    const number = Number(ticket.key);
    const own = ticket.tracker.slice('github.com/'.length).toLowerCase();
    const found = await gitHub.issueProjects(number);
    if (found === undefined) return { ...result, looked, nothing: 'not-an-issue' };
    const { items, unseen, more, refused } = found;
    const projects: ProjectResult[] = [];
    for (const item of items) {
      const shown = { title: visible(item.project.title), url: visible(item.project.url) };
      // Only the ticket's own issue, whatever GitHub's answer holds.
      if (item.content?.number !== number || item.content.repo.toLowerCase() !== own) {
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
  });
}

/**
 * Posts the notice of a ticket's pause, once per pause: fixed text of the factory, on the ticket's issue, or for a
 * ticket that is no issue on GitHub, on the thread it was going to post in. Says why when it was not posted, and
 * returns undefined when it was, or when it was posted or claimed before. For piece 12 too, whose check before a run
 * can pause a ticket.
 */
export async function noticePause(options: HostStepOptions, ticket: Ref, otherwise?: Ref): Promise<string | undefined> {
  const pause = pauseOf(options.store, ticket);
  if (pause === undefined || !claimNotice(options.store, ticket)) return undefined;
  const isIssue = /^github\.com\/[^/]+\/[^/]+$/.test(ticket.tracker) && /^[1-9]\d*$/.test(ticket.key);
  const thread = isIssue ? ticket : otherwise;
  if (thread === undefined) return 'There was no issue or pull request on GitHub to post the notice of the pause on.';
  const announced = { ticket, thread, fingerprint: '' };
  try {
    const gitHub = gitHubFor(options, thread.tracker);
    const text = Outgoing.comment(noticeText(ticket, pause.reason), thread.tracker);
    announced.fingerprint = commentFingerprint(text.text);
    announceComment(options.store, announced, 'notice');
    await posted(options, gitHub, announced, Number(thread.key), text);
    return undefined;
  } catch (error) {
    return `The notice of the pause could not be posted on #${thread.key}: ${(error as Error).message}`;
  }
}

/** The notice of a pause. It names the ticket as `wozka resume` takes it, and holds nothing of an agent or of GitHub. */
export const noticeText = ({ tracker, key }: Ref, reason: 'runs' | 'comments'): string =>
  `The Willy Wozka software factory paused its work on this ticket: it ${reason === 'runs' ? 'started more runs for it' : 'posted more comments here'} than it allows in an hour or a day. ` +
  `Nothing more happens until the developer runs \`wozka resume ${tracker}/${key}\` on their machine.`;

/** No agent works on the ticket meanwhile, and every value that one could have seen is known. */
async function step<T>(options: HostStepOptions, ticket: Ref, work: (place: Work, secrets: KnownSecrets) => Promise<T>): Promise<T> {
  return await withWork(options, ticket, async place => work(place, await secretsIn(place.secrets, options.keychain ?? macKeychain())), { waitMs: options.patienceMs });
}

const gitHubFor = ({ tokens = keychainTokens(), signal, address }: HostStepOptions, repo: string): GitHub => new GitHub({ repo, tokens, signal, address });
