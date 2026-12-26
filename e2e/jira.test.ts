// A ticket in Jira from its trigger to the merge, with the real Archon and the compiled factory, the stand-ins for Jira and
// for GitHub, and a script in the place of the model (test/stand-in-claude.py). The project has two repos. Needs no Docker
// and uses no model: docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { Git } from '../src/git.ts';
import { claudeProgram } from '../src/layout.ts';
import { jiraTicketOf } from '../src/state/jira.ts';
import { latestRun } from '../src/state/runs.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { newUpstream } from '../test/git-repos.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { readersOf } from '../test/jira-at.ts';
import { APP, onStop, oneAddress, stopRepos } from '../test/repos-at.ts';
import { type StandInGitHub, standInGitHub } from '../test/stand-in-github.ts';
import { JIRA_TOKEN, standInJira } from '../test/stand-in-jira.ts';
import { ticketAtGitHub } from '../test/ticket-at-github.ts';
import { jiraConfig, SITE, textOf, writeConfig } from '../test/ticket-at-jira.ts';
import { REPO, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';
import { FILES, FIX, REVIEW } from './bugfix-factory.ts';

setDefaultTimeout(300_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  await stopRepos();
});

// Asks until a comment names the app, keeps which copies it can read, and then picks bugfix in the app.
const TRIAGE = `Triage.

SH{ls > ../answer/why.md; if grep -q 'the app' ../input/triage.json; then printf '{"workflow": "bugfix", "repo": "${APP}", "why": "why.md"}' > ../answer/answer.json; else rm ../answer/why.md; printf '1. Which application is it?' > ../answer/questions.md; printf '{"questions": "questions.md"}' > ../answer/answer.json; fi}SH
`;

async function jiraFactory() {
  const made = await ticketAtGitHub({ files: FILES });
  onStop(made.gitHub);
  const app = await standInGitHub({ repo: APP });
  onStop(app);
  const upstream = await newUpstream(FILES);
  await new Git(join(upstream.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', '--force', app.dir, 'HEAD:refs/heads/main']);
  const jira = await standInJira({ site: SITE });
  onStop(jira);
  const gitHubs: Record<string, StandInGitHub> = { [REPO]: made.gitHub, [APP]: app };
  const address = oneAddress(gitHubs);
  const { layout, store } = made.at;
  await installAgents(layout, made.at.sbx.program);
  writeFiles(layout.commands, { 'triage.md': TRIAGE, 'bugfix.md': FIX(), 'review-change.md': REVIEW });
  writeConfig(layout.config, `${jiraConfig('', { repos: [REPO, APP] })}author: { name: Ana Lima, email: ana@acme.example }\n`);
  // The release has no way to be pointed at another server: its host steps get a `wozka` that knows the stand-ins.
  const place = { ...JSON.parse(made.place), address, repos: Object.fromEntries(Object.entries(gitHubs).map(([repo, { url, lfsUrl }]) => [repo, { url, lfsUrl }])) };
  const bin = tempDir();
  writeProgram(join(bin, 'wozka'), `#!/bin/sh\nexport WOZKA_HOME='${layout.home}' WOZKA_TEST_GITHUB_AT='${JSON.stringify(place)}' WOZKA_TEST_JIRA_AT='${jira.address}'\nexec '${process.execPath}' --no-env-file '${join(import.meta.dir, '..', 'test', 'host-step-main.ts')}' "$@"\n`);
  const options = {
    ...made.options, address, jiraTokens: async () => JIRA_TOKEN, jiraAddress: jira.address,
    remote: (repo: string) => ({ url: gitHubs[repo.toLowerCase()]!.url, lfsUrl: gitHubs[repo.toLowerCase()]!.lfsUrl, protocol: 'http' as const }),
  };
  const archon = { program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout), bin };
  const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...options, archon, sbx: made.at.sbx.program, pollMs: 200, graceMs: 30_000, raiseAgain: false });
  const out: string[] = [];
  const err: string[] = [];
  const dispatcher = new Dispatcher({ ciAllows: () => true, ...options, engine, say: line => err.push(line), out: line => out.push(line), err: line => err.push(line), stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
  stops.push(() => dispatcher.stop());
  const readers = readersOf({ jira, store, layout, gitHubs: new Map(Object.entries(gitHubs)), labels: { trigger: 'wozka', approved: 'approved', mode: 'label' } });
  await readers.pass();
  return {
    ...made, jira, app, layout, store, out, err,
    /** A pass of the poller, then of the dispatcher, and waits until what it started has ended. */
    pass: async () => {
      await readers.pass();
      await dispatcher.pass();
      await dispatcher.settled();
    },
    said: (ref: Ref) => jira.comments.filter(({ issue, author }) => issue === jira.issue(ref.key).id && author.login === 'ana').map(({ body }) => textOf(body)),
  };
}

test('a ticket for two repos: a colleague answers, bugfix runs in the app, its issue follows the work, and the merge ends it', async () => {
  const at = await jiraFactory();
  const issue = at.jira.act.create({ project: 'PLAT', key: 'PLAT-7', by: 'eve', summary: 'Cart total is wrong', description: 'The total is one too low.', type: 'Bug' });
  const ref: Ref = { tracker: SITE, key: 'PLAT-7' };
  at.jira.act.label('PLAT-7', 'wozka', 'ana');

  await at.pass();
  expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded' });
  expect(findTicket(at.store, ref)?.stage).toBe('questions');
  expect(at.said(ref)).toEqual([expect.stringContaining('Which application is it?')]);

  // eve can only comment, so that answer starts nothing. bob can edit the issue.
  at.jira.act.comment('PLAT-7', 'It is the app.', 'eve');
  await at.pass();
  expect(findTicket(at.store, ref)?.stage).toBe('questions');
  at.jira.act.comment('PLAT-7', 'It is the app, on every page.', 'bob');
  await at.pass();
  expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded', routedTo: 'bugfix', routedBy: 'triage' });
  expect(jiraTicketOf(at.store, ref)?.repo).toBe(APP);
  // The agent could read a copy of each.
  expect(at.said(ref).at(-1)).toContain('acme--app');
  expect(at.said(ref).at(-1)).toContain('acme--webshop');

  await at.pass();
  expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'succeeded' });
  expect(at.err).toEqual([]);
  expect(findTicket(at.store, ref)?.stage).toBe('review');
  const { branch, folder } = findWorktree(at.store, ref)!;
  const worktree = join(at.layout.worktrees, folder);
  const seen = readFileSync(join(worktree, 'seen', 'ticket.json'), 'utf8');
  expect(JSON.parse(seen)).toMatchObject({ ticket: { repo: APP, number: null, key: 'PLAT-7' }, title: 'Cart total is wrong' });
  // Text of someone who cannot start work and cannot answer stays out of what the agent reads.
  expect(seen).toContain('on every page');
  expect(seen).not.toContain('It is the app.');

  expect(at.gitHub.pulls).toEqual([]);
  expect(at.app.pulls).toMatchObject([{ title: 'Fix the cart total', draft: false, state: 'open', head: branch }]);
  const { number, body } = at.app.pulls[0]!;
  expect(body).toContain('Ticket: PLAT-7');
  expect(await at.app.git.text(['log', '-1', '--format=%B', `refs/heads/${branch}`])).toContain('Ticket: PLAT-7');
  // Jira: both statuses, one after the other, and one link.
  expect(issue.changes.flatMap(({ items }) => items).filter(({ field }) => field === 'status').map(({ toString }) => String(toString))).toEqual(['In Progress', 'In Review']);
  expect(issue.links).toMatchObject([{ url: `https://${APP}/pull/${number}` }]);

  at.app.act.merge(number, 'ana');
  await at.pass();
  expect(findTicket(at.store, ref)?.stage).toBe('ended');
  expect(existsSync(worktree)).toBe(false);
  expect(at.jira.issue('PLAT-7').status).toBe('In Review');
});
