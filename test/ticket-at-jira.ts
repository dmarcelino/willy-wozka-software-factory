// `ticketAtGitHub` with the stand-in for Jira beside it: a ticket that is the issue PLAT-7, with its worktree and sandbox
// in the one repo of its project, whose code goes to the stand-in for GitHub. For tests of the steps that write to Jira.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Git } from '../src/git.ts';
import type { HostStepOptions } from '../src/host-steps/host-steps.ts';
import { recordJiraTicketIn } from '../src/state/jira.ts';
import { recordThreadIn } from '../src/state/threads.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { Clone } from '../src/worktree/clone.ts';
import { moveTicketIn, recordTicketIn, type Ref, type Stage } from '../src/state/tickets.ts';
import { JIRA_TOKEN, standInJira } from './stand-in-jira.ts';
import { ticketAtGitHub } from './ticket-at-github.ts';
import { REPO, writeFiles } from './ticket-factory.ts';

export const SITE = 'acme.atlassian.net';
export const JIRA_TICKET: Ref = { tracker: SITE, key: 'PLAT-7' };

/** A machine configuration of one project, with the Jira project PLAT for the example repo. `more` are lines of the entry. */
export const jiraConfig = (more = '', { repos = [REPO], project = 'PLAT' }: { repos?: readonly string[]; project?: string } = {}): string =>
  `jira:\n  ${SITE}: { email: ana@acme.example }\ntrigger: { mode: label }\nprojects:\n  - repos: [${repos.join(', ')}]\n    tracker: { jira: ${SITE}, project: ${project} }\n    people: [{ github: rui-acme, email: rui@acme.example }]\n${more}`;

export const writeConfig = (path: string, text: string): void => {
  writeFileSync(path, text);
  chmodSync(path, 0o600);
};

export async function ticketAtJira({ stage = 'build', config = '', status }: { stage?: Stage; config?: string; status?: string } = {}) {
  const made = await ticketAtGitHub();
  const jira = await standInJira({ site: SITE });
  const { store, layout } = made.at;
  writeConfig(layout.config, jiraConfig(config));
  const options: HostStepOptions = { ...made.options, jiraTokens: async () => JIRA_TOKEN, jiraAddress: jira.address };
  const issue = jira.act.create({ project: 'PLAT', key: 'PLAT-7', by: 'bob', summary: 'Cart total wrong', description: 'The total is off by one.', ...(status !== undefined && { status }) });
  store.transaction(db => {
    recordTicketIn(db, JIRA_TICKET);
    recordJiraTicketIn(db, JIRA_TICKET, { issueId: issue.id, repo: REPO });
    recordThreadIn(db, JIRA_TICKET, JIRA_TICKET, 'issue', jira.now());
    if (stage !== 'triage') moveTicketIn(db, JIRA_TICKET, 'triage', stage);
  });
  const { branch } = await made.open(JIRA_TICKET);
  // Its folder is in lower case, unlike its key.
  const folder = join(layout.worktrees, findWorktree(store, JIRA_TICKET)!.folder);
  jira.requests.length = 0;
  return {
    ...made, jira, issue, options, store, layout, branch, folder,
    configure: (more: string) => writeConfig(layout.config, jiraConfig(more)),
    write: (files: Record<string, string>) => writeFiles(folder, files),
    text: (name: string, text: string) => {
      writeFiles(folder, { [`.wozka/out/${name}`]: text });
      return join('.wozka/out', name);
    },
    git: () => new Git(Clone.reader(layout, REPO).worktreeData(folder)!, { worktree: folder }),
    /** The comments on an issue, those of the factory by the account of the token. */
    said: (id = issue.id) => jira.comments.filter(comment => comment.issue === id && comment.author.login === 'ana').map(({ body }) => textOf(body)),
    /** What was sent to Jira that changes something. */
    writes: () => jira.writes(),
    stop: async () => {
      await made.gitHub.stop();
      await jira.stop();
    },
  };
}
export type TicketAtJira = Awaited<ReturnType<typeof ticketAtJira>>;

/** The words of a document, a line per block, without the invisible characters. */
export function textOf(document: unknown): string {
  const { text, content = [], type } = (document ?? {}) as { text?: string; content?: unknown[]; type?: string };
  if (typeof text === 'string') return text.replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  return content.map(textOf).join(type === 'paragraph' || type === 'heading' ? '' : '\n');
}
