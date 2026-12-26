// The factory of e2e/bugfix.test.ts and e2e/review.test.ts: the real Archon and the compiled factory, the poller against
// the stand-in for GitHub, the dispatcher of `wozka watch`, and a script in the place of the model
// (test/stand-in-claude.py), which the developer's own commands give it. docs/testing.md says how to run them.
import { expect } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { commentFingerprint, GitHub } from '../src/github/api.ts';
import { claudeProgram } from '../src/layout.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import { isOwnComment } from '../src/state/comments.ts';
import { latestRun } from '../src/state/runs.ts';
import type { Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { appKeysOf, TOKEN } from '../test/stand-in-github.ts';
import { ticketAtGitHub } from '../test/ticket-at-github.ts';
import { REPO, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';

/** What the stand-in for Claude Code and the commands below leave is not part of the work. */
export const FILES = { 'README.md': 'example\n', 'cart.ts': 'total = sum - 1\n', '.gitignore': 'started.jsonl\nseen/\n' };
// The developer's own commands, in the place of the factory's: the stand-in for Claude Code runs what is between SH{
// and }SH. Triage picks bugfix.
export const TRIAGE = `Triage.\n\nSH{printf 'Something that worked is broken.' > ../answer/why.md; printf '{"workflow": "bugfix", "why": "why.md"}' > ../answer/answer.json}SH\n`;
/** The fix: a test and the change, and what it read. `before` runs first. */
export const FIX = (before = '') =>
  `Fix it.\n\nSH{${before}mkdir -p seen .wozka/out; cp .wozka/in/ticket.json seen/; printf 'total = sum\\n' > cart.ts; printf 'expect(total).toBe(sum)\\n' > cart.test.ts; printf 'Fix the cart total' > .wozka/out/commit.md}SH\n`;
/** The review: resolves a conflict when there is one, keeps what it read, and writes the pull request. */
export const REVIEW = `Review.\n\nSH{mkdir -p seen .wozka/out; cp .wozka/in/change.diff seen/; if [ -f .wozka/in/conflict.json ]; then cp .wozka/in/conflict.json seen/; printf 'total = sum\\nshipping = 0\\n' > cart.ts; fi; printf 'Fix the cart total\\n\\n## Summary\\n\\nThe total was one too low.\\n\\n## Changed files\\n\\n| File | Change |\\n|---|---|\\n| cart.ts | The total |\\n| cart.test.ts | A test of it |\\n\\n## Tests\\n\\ncart.test.ts passes.\\n\\n## Against the ticket\\n\\nThe total is right.\\n' > .wozka/out/pull-request.md}SH\n`;

/**
 * A factory with a repo on the stand-in for GitHub, which holds `files` besides its own. What has to be stopped after the
 * test goes into `stops`. With `app`, a GitHub App of that id posts for the factory and opens the spec pull requests.
 */
export async function bugfixFactory(stops: (() => Promise<void>)[], files: Record<string, string> = {}, { app: id }: { app?: number } = {}) {
  const made = await ticketAtGitHub({ files: { ...FILES, ...files } });
  stops.push(made.gitHub.stop);
  const { at, gitHub } = made;
  const { layout, store } = at;
  const app = id === undefined ? undefined : gitHub.app({ id });
  const agents = await installAgents(layout, at.sbx.program);
  writeFiles(layout.commands, { 'triage.md': TRIAGE, 'bugfix.md': FIX(), 'review-change.md': REVIEW });
  writeFileSync(layout.config, `projects:\n  - repo: ${REPO}\ntrigger: { mode: label }\nauthor: { name: Ana Lima, email: ana@acme.example }\n${id === undefined ? '' : `apps: { acme: { id: ${id}, spec_pull_requests: true } }\n`}`, { mode: 0o600 });
  // The release has no way to be pointed at another server than GitHub: its host steps get a `wozka` that knows the stand-in.
  const bin = tempDir();
  const keys = join(tempDir(), 'keys.json');
  const key = id === undefined ? undefined : (await appKeysOf(gitHub)(id))!;
  if (key !== undefined) writeFileSync(keys, JSON.stringify({ [id!]: key }), { mode: 0o600 });
  writeProgram(join(bin, 'wozka'), `#!/bin/sh\nexport WOZKA_HOME='${layout.home}' WOZKA_TEST_GITHUB_AT='${made.place}'${key === undefined ? '' : ` WOZKA_TEST_APP_KEYS='${keys}'`}\nexec '${process.execPath}' --no-env-file '${join(import.meta.dir, '..', 'test', 'host-step-main.ts')}' "$@"\n`);
  const archon = { program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout), bin };
  const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...made.options, archon, sbx: at.sbx.program, pollMs: 200, graceMs: 30_000, raiseAgain: false });
  const out: string[] = [];
  const err: string[] = [];
  const dispatcher = new Dispatcher({ ciAllows: () => true, ...made.options, engine, say: line => err.push(line), out: line => out.push(line), err: line => err.push(line), stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
  stops.push(() => dispatcher.stop());
  const reader: RepoReader = {
    repo: REPO, gitHub: new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address }), store, layout,
    who: { developer: gitHub.people.get('ana')!.id, people: new Set(), ...(app !== undefined && { apps: new Set([app.account.id]) }) }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: () => {},
  };
  await readRepo(reader);
  const start = async () => {
    await readRepo(reader);
    await dispatcher.pass();
  };
  /** A ticket, triaged and routed to bugfix. */
  const routed = async () => {
    const issue = gitHub.act.issue({ title: 'Cart total is wrong', body: 'The total is one too low.', by: 'ana' });
    const ref: Ref = { tracker: REPO, key: String(issue.number) };
    gitHub.act.label(issue.number, 'wozka', 'ana');
    await start();
    await dispatcher.settled();
    expect(latestRun(store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded', routedTo: 'bugfix' });
    return { number: issue.number, ref };
  };
  const worktreeOf = (ref: Ref) => join(layout.worktrees, findWorktree(store, ref)!.folder);
  return {
    ...made, layout, store, out, err, dispatcher, start, routed, worktreeOf,
    marks: tempDir(),
    /** Archon as the engine starts it, to read its runs. */
    archon: agents.archon,
    /** The app, and its private key as the factory reads it. */
    app: app && { ...app, key: key! },
    /** A pass of the poller, then of the dispatcher, and waits until what it started has ended. */
    pass: async () => {
      await start();
      await dispatcher.settled();
    },
    commands: (files: Record<string, string>) => writeFiles(layout.commands, files),
    comments: (number: number) =>
      gitHub.comments
        .filter(comment => comment.number === number && isOwnComment(store, { tracker: REPO, key: String(number) }, { id: `comment-${comment.id}`, fingerprint: commentFingerprint(comment.body) }))
        .map(({ body }) => body),
    onGitHub: async (ref: Ref, file: string) => (await gitHub.git.run(['show', `refs/heads/${findWorktree(store, ref)!.branch}:${file}`], { accept: [0, 128] })).stdout,
    parents: async (ref: Ref) => (await gitHub.git.text(['rev-list', '--parents', '-n', '1', `refs/heads/${findWorktree(store, ref)!.branch}`])).trim().split(' ').length - 1,
    subjects: async (ref: Ref) => (await gitHub.git.text(['log', '--format=%s', `refs/heads/${findWorktree(store, ref)!.branch}`])).trim().split('\n'),
  };
}

