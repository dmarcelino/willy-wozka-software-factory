import { commentFingerprint, GitHub, GitHubError, type PullRequest } from '../github/api.ts';
import { keychainTokens } from '../github/token.ts';
import type { Author } from '../git.ts';
import { macKeychain } from '../keychain.ts';
import { type AgentFile, MissingFile, readAgentFile, removeAgentFile } from '../outgoing/agent-file.ts';
import { assertNoSecret, type KnownSecrets, secretsIn } from '../outgoing/secrets.ts';
import { Outgoing } from '../outgoing/text.ts';
import { type SandboxOptions, type Work, withWork } from '../sandbox/ticket-sandbox.ts';
import { announceComment, confirmComment, withdrawComment } from '../state/comments.ts';
import { recordThread } from '../state/threads.ts';
import type { Ref } from '../state/tickets.ts';
import { type CommitResult, commitWorktree, hasChanges } from '../worktree/commit.ts';
import { type PushResult, pushWorktree } from '../worktree/push.ts';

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
  return await step(options, ticket, async ({ folder }, secrets) => {
    let file: AgentFile;
    try {
      file = readAgentFile(folder, name);
    } catch (error) {
      // Gone with the commit, when the step was killed at its very end and is repeated.
      if (error instanceof MissingFile && !(await hasChanges({ ...options, onStep: undefined }, ticket))) return { result: 'nothing' };
      throw error;
    }
    const message = Outgoing.message(file.text);
    assertNoSecret(secrets, message, name);
    const result = await commitWorktree({ ...options, onStep: undefined }, ticket, { author, message, secrets });
    file.remove();
    return result;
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
      recordThread(options.store, { tracker: repo, key: String(open.number) }, ticket, 'pull-request');
      removeAgentFile(folder, name);
      return { ...open, created: false };
    }
    const file = readAgentFile(folder, name);
    const [first = '', ...rest] = file.text.trimStart().split('\n');
    const title = Outgoing.title(first);
    if (title.text === '') throw new Error(`The first line of ${name} has to be the title of the pull request. None was opened.`);
    const text = Outgoing.pullRequest(rest.join('\n'), repo, ticket);
    for (const part of [title, text]) assertNoSecret(secrets, part, name);
    const made = await gitHub.createPullRequest({ branch, base, title, text, draft });
    // So that the poller follows its comments, reviews, merge and close. Killed before this, the repeated step finds it.
    recordThread(options.store, { tracker: repo, key: String(made.number) }, ticket, 'pull-request');
    file.remove();
    return { ...made, created: true };
  });
}

/** Posts a comment on the issue of the ticket, or on its open pull request. Nowhere else. */
export async function postComment(options: HostStepOptions, ticket: Ref, { text: name, on }: { text: string; on: 'issue' | 'pull request' }): Promise<{ id: string }> {
  return await step(options, ticket, async ({ folder, repo, branch, base }, secrets) => {
    if (on === 'issue' && !/^github\.com\/.+#[1-9]\d*$/.test(`${ticket.tracker}#${ticket.key}`)) {
      throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is no issue on GitHub. There, a comment can only go to its pull request. Nothing was posted.`);
    }
    const place = on === 'issue' ? ticket.tracker : repo;
    const gitHub = gitHubFor(options, place);
    await gitHub.checkToken();
    const number = on === 'issue' ? Number(ticket.key) : (await gitHub.openPullRequest(branch, base))?.number;
    if (number === undefined) throw new Error(`There is no open pull request from ${branch} to ${base} in ${repo}. Nothing was posted.`);

    const file = readAgentFile(folder, name);
    const text = Outgoing.comment(file.text, place);
    if (text.text === '') throw new Error(`${name} is empty. Nothing was posted.`);
    assertNoSecret(secrets, text, name);
    const announced = { ticket, thread: { tracker: place, key: String(number) }, fingerprint: commentFingerprint(text.text) };
    // Before it is posted: the poller can see it before the answer is here.
    announceComment(options.store, announced);
    let id: string;
    try {
      id = await gitHub.comment(number, text);
    } catch (error) {
      // Or it was never sent. After anything else it can be there, and would then have to be known as the factory's.
      if (error instanceof GitHubError && error.refused) withdrawComment(options.store, announced);
      throw error;
    }
    confirmComment(options.store, announced, id);
    file.remove();
    return { id };
  });
}

/** No agent works on the ticket meanwhile, and every value that one could have seen is known. */
async function step<T>(options: HostStepOptions, ticket: Ref, work: (place: Work, secrets: KnownSecrets) => Promise<T>): Promise<T> {
  return await withWork(options, ticket, async place => work(place, await secretsIn(place.secrets, options.keychain ?? macKeychain())), { waitMs: options.patienceMs });
}

const gitHubFor = ({ tokens = keychainTokens(), signal, address }: HostStepOptions, repo: string): GitHub => new GitHub({ repo, tokens, signal, address });
