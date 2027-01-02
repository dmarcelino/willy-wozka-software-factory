// A story with the real Archon and the compiled factory (e2e/bugfix-factory.ts): the factory's workflows `story`,
// `spec-fix` and `story-build`, with the developer's own commands giving the stand-in for Claude Code a script in the
// place of the model. The scripts write OpenSpec's files themselves: the OpenSpec CLI is tried in a real sandbox, in
// sandbox/tools.test.ts. docs/stories.md says what a story does. Needs no Docker and uses no model: docs/testing.md
// says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { claudeProgram } from '../src/layout.ts';
import { STALE_APPROVAL_COMMENT } from '../src/spec/approval.ts';
import type { SpecInput } from '../src/spec/input.ts';
import { findSpec } from '../src/spec/records.ts';
import { latestRun } from '../src/state/runs.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { commit } from '../test/git-repos.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { until } from '../test/triage-at.ts';
import { REPO, writeFiles } from '../test/ticket-factory.ts';
import { bugfixFactory } from './bugfix-factory.ts';

setDefaultTimeout(600_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const CHANGE = 'openspec/changes/add-order-export';
// The developer's own commands, in the place of the factory's. Triage picks story.
const TRIAGE = `Triage.\n\nSH{printf 'A new feature.' > ../answer/why.md; printf '{"workflow": "story", "why": "why.md"}' > ../answer/answer.json}SH\n`;
/** What `openspec init --tools none` writes. */
const SETUP = "Set it up.\n\nSH{mkdir -p openspec/specs openspec/changes/archive; printf 'schema: spec-driven\\n' > openspec/config.yaml; touch openspec/specs/.gitkeep openspec/changes/archive/.gitkeep}SH\n";
const PROPOSE = `Write the spec.\n\nSH{mkdir -p .wozka/out ${CHANGE}/specs/orders; printf '## Why\\n\\nOrders can be exported.\\n' > ${CHANGE}/proposal.md; printf '## ADDED Requirements\\n\\n### Requirement: Export\\n' > ${CHANGE}/specs/orders/spec.md; printf -- '- [ ] 1.1 Export the orders\\n' > ${CHANGE}/tasks.md; printf 'Propose the export of orders' > .wozka/out/commit.md; printf 'Export orders\\n\\n## Summary\\n\\nOrders can be exported.\\n\\n## What will change\\n\\nAn export.\\n\\n## Open questions\\n\\nNone\\n' > .wozka/out/spec-pull-request.md}SH\n`;
/** The revision: keeps what it read among the `marks`, adds the date filter, and answers. `before` runs first. */
const SPEC_FIX = (marks: string, before = '') =>
  `Revise the spec.\n\nSH{${before}mkdir -p .wozka/out; cp .wozka/in/spec.json "${marks}/fix-spec.json"; cp .wozka/in/review.json "${marks}/fix-review.json"; printf '## Why\\n\\nOrders can be exported, with a date filter.\\n' > ${CHANGE}/proposal.md; printf 'Add the date filter to the export' > .wozka/out/commit.md; printf '{"replies": [], "answer": "Added a date filter to the proposal."}' > .wozka/out/replies.json}SH\n`;
const APPLY = `Build it.\n\nSH{mkdir -p seen .wozka/out; cp .wozka/in/spec.json seen/build-spec.json; printf 'export orders\\n' > export.ts; printf -- '- [x] 1.1 Export the orders\\n' > ${CHANGE}/tasks.md; printf 'Export the orders' > .wozka/out/commit.md}SH\n`;
/** The review: archives the change last, as `openspec archive -y` does, and writes the pull request. */
const REVIEW = `Review it.\n\nSH{mkdir -p seen .wozka/out openspec/specs/orders; cp .wozka/in/change.diff seen/; cp ${CHANGE}/specs/orders/spec.md openspec/specs/orders/spec.md; mv ${CHANGE} openspec/changes/archive/2026-12-20-add-order-export; printf 'Archive the export of orders' > .wozka/out/commit.md; printf 'Export orders\\n\\n## Summary\\n\\nOrders can be exported.\\n\\n## Changed files\\n\\n| File | Change |\\n|---|---|\\n| export.ts | The export |\\n\\n## Tests\\n\\nNone.\\n\\n## Against the ticket\\n\\nDone.\\n\\n## Against the spec\\n\\nExport: export.ts.\\n' > .wozka/out/pull-request.md}SH\n`;

const ARCHIVED = 'openspec/changes/archive/2026-12-20-add-order-export';
/**
 * The build as the factory's commands ask for it, also after an earlier run archived the change: then `apply` changes
 * nothing and only writes the message for what has no commit yet, and `review` does not archive again. Each keeps the
 * names of its input files among the `marks`. The first two reviews wait once the change is archived, until they are stopped.
 */
const APPLY_CUT_OFF = (marks: string) =>
  `Build it.\n\nSH{ls .wozka/in > "${marks}/apply-$(ls "${marks}" | grep -c '^apply-')"; mkdir -p .wozka/out; if [ -d ${CHANGE} ]; then printf 'export orders\\n' > export.ts; printf -- '- [x] 1.1 Export the orders\\n' > ${CHANGE}/tasks.md; printf 'Export the orders' > .wozka/out/commit.md; elif [ -d ${ARCHIVED} ]; then printf 'Archive the export of orders' > .wozka/out/commit.md; fi}SH\n`;
const REVIEW_CUT_OFF = (marks: string) =>
  `Review it.\n\nSH{n=$(ls "${marks}" | grep -c '^review-'); cp .wozka/in/change.diff "${marks}/diff-$n"; ls .wozka/in > "${marks}/review-$n"; mkdir -p .wozka/out openspec/specs/orders; if [ -d ${CHANGE} ]; then cp ${CHANGE}/specs/orders/spec.md openspec/specs/orders/spec.md; mv ${CHANGE} ${ARCHIVED}; fi; if [ $n -lt 2 ]; then touch "${marks}/archived-$n"; while :; do sleep 0.1; done; fi; printf 'Export orders\\n\\n## Summary\\n\\nOrders can be exported.\\n' > .wozka/out/pull-request.md}SH\n`;

/** The next `wozka watch` of the same factory, after the one before was stopped. */
function nextWatch(at: Awaited<ReturnType<typeof bugfixFactory>>) {
  const { layout, options } = at;
  const bin = tempDir();
  // As in bugfixFactory: the release's own `wozka` knows only the real GitHub.
  writeProgram(join(bin, 'wozka'), `#!/bin/sh\nexport WOZKA_HOME='${layout.home}' WOZKA_TEST_GITHUB_AT='${at.place}'\nexec '${process.execPath}' --no-env-file '${join(import.meta.dir, '..', 'test', 'host-step-main.ts')}' "$@"\n`);
  const archon = { program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout), bin };
  const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...options, archon, sbx: at.at.sbx.program, pollMs: 200, graceMs: 30_000, raiseAgain: false });
  const dispatcher = new Dispatcher({ ciAllows: () => true, ...options, engine, say: line => at.err.push(line), out: line => at.out.push(line), err: line => at.err.push(line), stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
  stops.push(() => dispatcher.stop());
  return dispatcher;
}

describe('a story with the real Archon', () => {
  test('setup and spec, a revision, an approval of the earlier version, the build of the current one, and the merge', async () => {
    const at = await bugfixFactory(stops);
    at.commands({ 'triage.md': TRIAGE, 'openspec-setup.md': SETUP, 'story-propose.md': PROPOSE, 'spec-fix.md': SPEC_FIX(at.marks), 'story-apply.md': APPLY, 'story-review.md': REVIEW });
    const issue = at.gitHub.act.issue({ title: 'Export orders', body: 'Let the shop export its orders.', by: 'ana' });
    const { number } = issue;
    const ref: Ref = { tracker: REPO, key: String(number) };
    const at12 = `${REPO} #${number}`;
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded', routedTo: 'story' });

    // The spec run: a repo without OpenSpec gets a setup commit of its own, then the change, on the spec branch.
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'story', state: 'succeeded' });
    expect(at.err).toEqual([]);
    expect(at.out).toContain(`${at12}: its spec pull request is open, and waits for an approval`);
    expect(findTicket(at.store, ref)?.stage).toBe('spec-approval');
    const { branch } = findWorktree(at.store, ref)!;
    const specBranch = `${branch}-spec`;
    const git = (args: string[]) => at.gitHub.git.run(args, { accept: [0, 1, 128] });
    const onBranch = async (name: string) => (await git(['show-ref', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;
    const show = async (name: string, file: string) => (await git(['show', `refs/heads/${name}:${file}`])).stdout;
    expect(await onBranch(branch)).toBe(false);
    const subjects = (await git(['log', '--format=%s', `main..refs/heads/${specBranch}`])).stdout.trim().split('\n');
    expect(subjects).toEqual(['Propose the export of orders', "Set up OpenSpec for the factory's stories"]);
    const setupFiles = (await git(['show', '--name-only', '--format=', `refs/heads/${specBranch}~1`])).stdout.trim().split('\n').sort();
    expect(setupFiles).toEqual(['openspec/changes/archive/.gitkeep', 'openspec/config.yaml', 'openspec/specs/.gitkeep']);
    expect(await show(specBranch, '.wozka/out/spec-pull-request.md')).toBe('');
    expect(at.gitHub.pulls).toHaveLength(1);
    const spec = at.gitHub.pulls[0]!;
    expect(spec).toMatchObject({ title: 'Export orders', head: specBranch, base: 'main', draft: true, state: 'open' });
    expect(spec.body).toContain(`For #${number}. This pull request holds only the spec.`);
    expect(spec.body.match(/closes #\d+/gi)).toBeNull();
    const first = findSpec(at.store, ref)!.pushedCommit!;

    // A comment starts the revision. While it runs, the developer approves the version it is revising.
    const marks = at.marks;
    at.commands({ 'spec-fix.md': SPEC_FIX(marks, `touch '${join(marks, 'fixing')}'; while [ ! -f '${join(marks, 'go')}' ]; do sleep 0.1; done; `) });
    at.gitHub.act.comment(spec.number, 'The export needs a date filter', 'ana');
    await at.start();
    await until(() => existsSync(join(marks, 'fixing')), 240_000);
    at.gitHub.act.comment(spec.number, 'approved', 'ana');
    // Read by the poller, for the commit that GitHub has now: the first.
    await at.start();
    writeFileSync(join(marks, 'go'), '');
    await at.dispatcher.settled();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'spec-fix', state: 'succeeded' });
    const worktree = at.worktreeOf(ref);
    expect(JSON.parse(readFileSync(join(marks, 'fix-spec.json'), 'utf8'))).toEqual({ pullRequest: spec.number, change: 'add-order-export', commit: first, folder: CHANGE } satisfies SpecInput);
    expect(JSON.parse(readFileSync(join(marks, 'fix-review.json'), 'utf8'))).toMatchObject({ pullRequest: spec.number, started: [expect.stringMatching(/^comment-/)] });
    const revised = findSpec(at.store, ref)!.pushedCommit!;
    expect(revised).not.toBe(first);
    expect(await show(specBranch, `${CHANGE}/proposal.md`)).toContain('with a date filter');
    expect(at.gitHub.comments.filter(comment => comment.number === spec.number).map(({ body }) => body)).toContainEqual(expect.stringContaining('Added a date filter to the proposal.'));

    // The approval of the earlier version starts nothing, and is told once.
    await at.pass();
    const stale = () => at.gitHub.comments.filter(comment => comment.number === spec.number && comment.body.startsWith(STALE_APPROVAL_COMMENT));
    expect(stale()).toHaveLength(1);
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'spec-fix' });
    expect(findTicket(at.store, ref)?.stage).toBe('spec-approval');

    // The approval of the current version starts the build.
    at.gitHub.act.label(spec.number, 'approved', 'ana');
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'story-build', state: 'succeeded' });
    expect(at.err.filter(line => line.startsWith(at12) && !line.includes('earlier version of the spec'))).toEqual([]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    expect(JSON.parse(readFileSync(join(worktree, 'seen', 'build-spec.json'), 'utf8'))).toMatchObject({ pullRequest: spec.number, commit: revised });
    expect(stale()).toHaveLength(1);
    // The code pull request: the spec, the code and the archived change, and it links its spec.
    const code = at.gitHub.pulls.find(pull => pull.head === branch)!;
    expect(code).toMatchObject({ draft: false, state: 'open', base: 'main' });
    expect(code.body).toContain(`Closes #${number}`);
    expect(code.body).toContain(`Spec: #${spec.number}`);
    expect(await show(branch, 'export.ts')).toBe('export orders\n');
    expect(await show(branch, 'openspec/config.yaml')).toBe('schema: spec-driven\n');
    expect(await show(branch, 'openspec/changes/archive/2026-12-20-add-order-export/tasks.md')).toBe('- [x] 1.1 Export the orders\n');
    expect(await show(branch, 'openspec/specs/orders/spec.md')).toContain('### Requirement: Export');
    expect(await show(branch, `${CHANGE}/proposal.md`)).toBe('');
    expect(await show(branch, '.wozka/in/spec.json')).toBe('');
    // The spec pull request: closed without a merge, with the link to the code pull request.
    expect(at.gitHub.pulls.find(pull => pull.number === spec.number)).toMatchObject({ state: 'closed', merged: false });
    expect(at.gitHub.comments.filter(comment => comment.number === spec.number).at(-1)!.body).toContain(`pull/${code.number}`);

    // The merge: neither branch, sandbox, worktree nor Archon folder is left.
    at.gitHub.act.merge(code.number, 'ana');
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
    expect([await onBranch(branch), await onBranch(specBranch)]).toEqual([false, false]);
    expect(findSandbox(at.store, ref, 'work')).toBeUndefined();
    expect(findWorktree(at.store, ref)).toBeUndefined();
    expect(existsSync(worktree)).toBe(false);
    const root = join(at.layout.archonHome, 'workspaces');
    expect((existsSync(root) ? readdirSync(root) : []).flatMap(kind => readdirSync(join(root, kind)))).toEqual([]);
  });

  test('a build that was cut off after the archive goes on to its pull request, with the archive not committed yet, and then committed', async () => {
    const at = await bugfixFactory(stops);
    const { marks } = at;
    at.commands({ 'triage.md': TRIAGE, 'openspec-setup.md': SETUP, 'story-propose.md': PROPOSE, 'story-apply.md': APPLY_CUT_OFF(marks), 'story-review.md': REVIEW_CUT_OFF(marks) });
    const { number } = at.gitHub.act.issue({ title: 'Export orders', body: 'Let the shop export its orders.', by: 'ana' });
    const ref: Ref = { tracker: REPO, key: String(number) };
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    const spec = at.gitHub.pulls[0]!;
    at.gitHub.act.label(spec.number, 'approved', 'ana');
    await at.start();
    const worktree = at.worktreeOf(ref);
    const { branch } = findWorktree(at.store, ref)!;
    const local = async () => (await at.at.clone().text(['log', '--first-parent', '--format=%s', `refs/heads/${branch}`])).trim().split('\n');
    const input = (name: string) => readFileSync(join(marks, name), 'utf8').trim().split('\n');
    const stopped = { workflow: 'story-build', state: 'cancelled', reason: 'stopped' };

    // Ended as Ctrl-C does, once the review had archived the change: nothing of that has a commit.
    await until(() => existsSync(join(marks, 'archived-0')), 240_000);
    await at.dispatcher.stop();
    expect(latestRun(at.store, ref)).toMatchObject(stopped);
    expect([existsSync(join(worktree, CHANGE)), existsSync(join(worktree, ARCHIVED))]).toEqual([false, true]);
    expect((await local())[0]).toBe('Export the orders');
    expect(input('apply-0')).not.toContain('continued.json');

    // Continued: the commit after `apply` holds the archive. Ended again in the review, after that commit.
    await commit(at.at.upstream.dir, { 'later.ts': 'later\n' });
    await at.publish();
    const second = nextWatch(at);
    await second.pass();
    await until(() => existsSync(join(marks, 'archived-1')), 240_000);
    await second.stop();
    expect(latestRun(at.store, ref)).toMatchObject(stopped);
    expect((await local()).slice(0, 2)).toEqual([`Merge branch 'main' into ${branch}`, 'Archive the export of orders']);
    expect(at.gitHub.pulls).toHaveLength(1);

    // Continued once more, with nothing left to commit: up to the pull request.
    const third = nextWatch(at);
    await third.pass();
    await third.settled();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'story-build', state: 'succeeded' });
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    for (const n of [1, 2]) for (const name of ['apply', 'review']) expect(input(`${name}-${n}`)).toEqual(expect.arrayContaining(['change.diff', 'continued.json', 'spec.json', 'ticket.json']));
    expect(readFileSync(join(marks, 'diff-2'), 'utf8')).toContain('+export orders');
    const code = at.gitHub.pulls.find(pull => pull.head === branch)!;
    expect(code).toMatchObject({ title: 'Export orders', draft: false, state: 'open', base: 'main' });
    expect(code.body).toContain(`Spec: #${spec.number}`);
    expect(await at.onGitHub(ref, 'export.ts')).toBe('export orders\n');
    expect(await at.onGitHub(ref, 'later.ts')).toBe('later\n');
    expect(await at.onGitHub(ref, `${ARCHIVED}/tasks.md`)).toBe('- [x] 1.1 Export the orders\n');
    expect(await at.onGitHub(ref, 'openspec/specs/orders/spec.md')).toContain('### Requirement: Export');
    expect(await at.onGitHub(ref, `${CHANGE}/proposal.md`)).toBe('');
    // Archived once, and committed once.
    expect((await at.subjects(ref)).filter(subject => subject === 'Archive the export of orders')).toHaveLength(1);
    expect(readdirSync(join(worktree, 'openspec/changes/archive')).filter(name => name !== '.gitkeep')).toEqual(['2026-12-20-add-order-export']);
    expect(at.gitHub.pulls.find(pull => pull.number === spec.number)).toMatchObject({ state: 'closed', merged: false });
    // Told of no failure.
    expect(at.gitHub.comments.filter(({ body }) => body.startsWith(WORK_FAILED_COMMENT))).toEqual([]);
  });

  test('with a GitHub App: it opens the spec pull request and posts, an approving review starts the build, and a run sees neither its key nor its token', async () => {
    const at = await bugfixFactory(stops, {}, { app: 123456 });
    const { app } = at;
    const APP = 'acme-wozka[bot]';
    const seen = join(at.marks, 'environment');
    at.commands({ 'triage.md': TRIAGE, 'openspec-setup.md': SETUP, 'story-propose.md': PROPOSE, 'spec-fix.md': SPEC_FIX(at.marks), 'story-apply.md': APPLY, 'story-review.md': REVIEW });
    // The developer's own `spec-fix`: as the factory's, with a shell step that prints its environment after the app posted.
    const step = (name: string) => `bash: '"$WOZKA_BIN/wozka" host-step ${name}'`;
    writeFiles(at.layout.workflows, {
      'spec-fix.yaml': `name: spec-fix\ndescription: The factory's, and prints its environment.\nnodes:\n  - id: fix\n    provider: claude\n    command: spec-fix\n  - id: commit\n    depends_on: [fix]\n    ${step('commit --text .wozka/out/commit.md')}\n  - id: push\n    depends_on: [commit]\n    ${step('push --spec')}\n  - id: reply\n    depends_on: [push]\n    ${step('reply --spec --text .wozka/out/replies.json')}\n  - id: look\n    depends_on: [reply]\n    bash: 'env > "${seen}"'\n`,
    });
    const { number } = at.gitHub.act.issue({ title: 'Export orders', body: 'Let the shop export its orders.', by: 'ana' });
    const ref: Ref = { tracker: REPO, key: String(number) };
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    expect(at.err).toEqual([]);
    expect(findTicket(at.store, ref)?.stage).toBe('spec-approval');
    const spec = at.gitHub.pulls[0]!;
    expect(spec).toMatchObject({ user: { login: APP }, draft: true, state: 'open' });
    expect(spec.body).toContain('approve this pull request in a review');
    const on = () => at.gitHub.comments.filter(comment => comment.number === spec.number).map(({ body, user }) => ({ body, by: user.login }));

    // A comment starts the revision, and the app answers. Its answer starts nothing.
    at.gitHub.act.comment(spec.number, 'The export needs a date filter', 'ana');
    await at.start();
    await at.gitHub.act.review(spec.number, 'ana', 'APPROVED');
    const first = findSpec(at.store, ref)!.pushedCommit!;
    await at.dispatcher.settled();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'spec-fix', state: 'succeeded' });
    expect(findSpec(at.store, ref)!.pushedCommit).not.toBe(first);
    expect(on()).toContainEqual({ body: expect.stringContaining('Added a date filter to the proposal.'), by: APP });

    // Escape: what the shell step printed. Control: the author of the configuration, which is put into that environment, is found.
    const environment = readFileSync(seen, 'utf8');
    expect(environment).toContain('ana@acme.example');
    expect(app!.tokens.length).toBeGreaterThan(0);
    for (const secret of [app!.key, app!.key.slice(100, 140), app!.pem.split('\n')[3]!, ...app!.tokens.map(({ token }) => token)]) expect(environment).not.toContain(secret);

    // The approving review was of the commit before the revision: told by the app, and nothing starts.
    await at.pass();
    expect(on().filter(({ body }) => body.startsWith(STALE_APPROVAL_COMMENT)).map(({ by }) => by)).toEqual([APP]);
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'spec-fix' });

    // One of the current commit starts the build, and the code pull request is the developer's.
    await at.gitHub.act.review(spec.number, 'ana', 'APPROVED');
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'story-build', state: 'succeeded' });
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    const code = at.gitHub.pulls.find(pull => pull.number !== spec.number)!;
    expect(code).toMatchObject({ user: { login: 'ana' }, draft: false, state: 'open' });
    expect(at.gitHub.pulls.find(pull => pull.number === spec.number)).toMatchObject({ state: 'closed', merged: false });
    expect(on().at(-1)).toMatchObject({ body: expect.stringContaining(`pull/${code.number}`), by: APP });
    // All the factory's comments are the app's: the developer wrote one.
    expect(at.gitHub.comments.filter(({ user }) => user.login !== APP).map(({ body }) => body)).toEqual(['The export needs a date filter']);
  });
});
