// Triage with the real Archon and the compiled factory: the poller against the stand-in for GitHub, the dispatcher of
// `wozka watch`, and a script in the place of the model (test/stand-in-claude.py). Needs no Docker and uses no model:
// docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { commentFingerprint, GitHub } from '../src/github/api.ts';
import { claudeProgram } from '../src/layout.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import { isOwnComment } from '../src/state/comments.ts';
import { eventsOf } from '../src/state/events.ts';
import { latestRun } from '../src/state/runs.ts';
import { findTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { tempDir } from '../test/helpers.ts';
import { TOKEN } from '../test/stand-in-github.ts';
import { ticketAtGitHub } from '../test/ticket-at-github.ts';
import { REPO, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';

setDefaultTimeout(300_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

// The developer's own prompt for triage, in the place of the factory's: the stand-in for Claude Code runs what is
// between SH{ and }SH. It asks until a comment names the page, and then picks bugfix.
const TRIAGE = `Triage.

SH{if grep -q 'the cart page' ../input/triage.json; then printf 'Something that worked is broken.' > ../answer/why.md; printf '{"workflow": "bugfix", "why": "why.md"}' > ../answer/answer.json; else printf '1. Which page is it?' > ../answer/questions.md; printf '{"questions": "questions.md"}' > ../answer/answer.json; fi}SH
`;
// A workflow that can be chosen, and leaves a file in the worktree it runs in.
const BUGFIX = 'name: bugfix\ndescription: Use this when something that worked is broken.\ntags: [ticket]\nnodes:\n  - id: work\n    bash: |\n      pwd > bugfix-ran\n';

async function triageFactory() {
  const made = await ticketAtGitHub();
  stops.push(made.gitHub.stop);
  const { at, gitHub } = made;
  const { layout, store } = at;
  await installAgents(layout, at.sbx.program);
  writeFiles(layout.workflows, { 'bugfix.yaml': BUGFIX });
  writeFiles(layout.commands, { 'triage.md': TRIAGE });
  writeFileSync(layout.config, `projects:\n  - repo: ${REPO}\ntrigger: { mode: label }\n`, { mode: 0o600 });
  const archon = { program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) };
  const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...made.options, archon, sbx: at.sbx.program, pollMs: 200, graceMs: 30_000, raiseAgain: false });
  const out: string[] = [];
  const err: string[] = [];
  const dispatcher = new Dispatcher({ ciAllows: () => true, ...made.options, engine, say: line => err.push(line), out: line => out.push(line), err: line => err.push(line), stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
  stops.push(() => dispatcher.stop());
  const reader: RepoReader = {
    repo: REPO, gitHub: new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address }), store, layout,
    who: { developer: gitHub.people.get('ana')!.id, people: new Set() }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: () => {},
  };
  // The first pass sets where reading starts.
  await readRepo(reader);
  return {
    ...made, layout, store, engine, dispatcher, out, err,
    /** A pass of the poller, then of the dispatcher, and waits until what it started has ended. */
    pass: async () => {
      await readRepo(reader);
      await dispatcher.pass();
      await dispatcher.settled();
    },
    /** The factory's comments on an issue: those it knows as its own. */
    comments: (number: number) =>
      gitHub.comments
        .filter(comment => comment.number === number && isOwnComment(store, { tracker: REPO, key: String(number) }, { id: `comment-${comment.id}`, fingerprint: commentFingerprint(comment.body) }))
        .map(({ body }) => body),
  };
}

describe('triage with the real Archon', () => {
  test('a trigger ends with questions; the answer routes to bugfix, which then runs in the ticket\'s worktree', async () => {
    const at = await triageFactory();
    const issue = at.gitHub.act.issue({ title: 'Cart total is wrong', body: 'The total is off by one.', by: 'bob' });
    const ref = { tracker: REPO, key: String(issue.number) };
    at.gitHub.act.label(issue.number, 'wozka', 'ana');

    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded' });
    expect(findTicket(at.store, ref)?.stage).toBe('questions');
    expect(at.comments(issue.number)).toEqual([expect.stringContaining('1. Which page is it?')]);
    expect(findWorktree(at.store, ref)).toBeUndefined();

    at.gitHub.act.comment(issue.number, 'It is the cart page.', 'ana');
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded', routedTo: 'bugfix', routedBy: 'triage' });
    expect(findTicket(at.store, ref)?.stage).toBe('spec');
    expect(at.comments(issue.number).at(-1)).toContain('The factory starts on this ticket with the workflow `bugfix`. Why it fits:');

    await at.pass();
    const run = latestRun(at.store, ref)!;
    expect(run).toMatchObject({ workflow: 'bugfix', state: 'succeeded' });
    const worktree = join(at.layout.worktrees, findWorktree(at.store, ref)!.folder);
    expect(existsSync(join(worktree, 'bugfix-ran'))).toBe(true);
    // The event of the trigger, done once the routed run ended; the answer was covered by the second triage.
    expect(eventsOf(at.store, ref).map(({ kind, state }) => [kind, state])).toEqual([['triggered', 'done'], ['comment', 'done']]);
    expect(at.out.filter(line => line.includes(`#${issue.number}:`))).toEqual([
      `${REPO} #${issue.number}: triage started (run ${run.continues! - 1})`,
      `${REPO} #${issue.number}: triage ended: questions posted`,
      `${REPO} #${issue.number}: triage started (run ${run.continues})`,
      `${REPO} #${issue.number}: triage ended: bugfix chosen, by triage`,
      `${REPO} #${issue.number}: bugfix started (run ${run.id})`,
      `${REPO} #${issue.number}: bugfix ended: succeeded`,
    ]);
    // This bugfix of the developer's opens no pull request.
    expect(at.err).toEqual([`${REPO} #${issue.number}: bugfix succeeded, but the ticket did not reach review: no pull request that is ready for review was opened.`]);
    expect(readFileSync(join(worktree, 'bugfix-ran'), 'utf8').trim()).not.toBe('');
  });

  test('two tickets: each triage copy is its own folder for Archon, and the second asks too', async () => {
    const at = await triageFactory();
    const issues = [at.gitHub.act.issue({ title: 'One', body: 'First.', by: 'bob' }), at.gitHub.act.issue({ title: 'Two', body: 'Second.', by: 'bob' })];
    for (const { number } of issues) at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    // First, because it says why.
    expect(at.err).toEqual([]);
    for (const { number } of issues) {
      const ref = { tracker: REPO, key: String(number) };
      expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded' });
      expect(findTicket(at.store, ref)?.stage).toBe('questions');
    }
  });
});
