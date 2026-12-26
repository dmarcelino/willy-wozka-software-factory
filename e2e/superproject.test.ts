// A ticket of a superproject with the real Archon and the compiled factory, from the issue to the last merge: the poller
// for three repos, each on a stand-in for GitHub of its own, the dispatcher of `wozka watch`, the factory's own workflows,
// and the developer's own commands that give the stand-in for Claude Code a script in the place of the model.
// docs/superprojects.md says what it does. Needs no Docker and uses no model: docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { GitHub } from '../src/github/api.ts';
import { claudeProgram } from '../src/layout.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import type { ReviewInput } from '../src/review/input.ts';
import { latestRun, runsOf } from '../src/state/runs.ts';
import { allSandboxes } from '../src/state/sandboxes.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { worktreesOf } from '../src/state/worktrees.ts';
import type { ReposInput } from '../src/work/input.ts';
import { AUTHOR } from '../test/git-repos.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { TOKEN } from '../test/stand-in-github.ts';
import { API, APP, PLATFORM } from '../test/superproject-at.ts';
import { stopSuperproject, superprojectAtGitHub } from '../test/superproject-at-github.ts';
import { writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';

setDefaultTimeout(600_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  await stopSuperproject();
});

/** What the stand-in for Claude Code and the commands below leave is not part of the work. */
const IGNORED = { '.gitignore': 'started.jsonl\nseen/\n' };
const REPOS = [API, APP, PLATFORM];

const sh = (script: string) => `Do it.\n\nSH{${script}}SH\n`;
const triageTo = (workflow: string) => sh(`cp ../source/libs/api/src/api.ts ../answer/seen.txt 2>/dev/null; printf 'It fits.' > ../answer/why.md; printf '{"workflow": "${workflow}", "why": "why.md"}' > ../answer/answer.json; rm -f ../answer/seen.txt`);
const PULL_REQUEST = "printf 'Export orders\\n\\n## Summary\\n\\nOrders can be exported.\\n' > .wozka/out/pull-request.md";
/** The fix changes the API and the superproject, and keeps what it was told about the repos. */
const FIX = sh("mkdir -p seen docs .wozka/out; cp .wozka/in/repos.json seen/; printf 'export\\n' > libs/api/src/api.ts; printf 'orders\\n' > docs/orders.md; printf 'Export the orders' > .wozka/out/commit.md");
const REVIEW = sh(`mkdir -p seen .wozka/out; cp .wozka/in/change.diff seen/; ${PULL_REQUEST}`);
/** The answer to a review changes the third repo, which has no pull request yet. */
const REVIEW_FIX = sh(`mkdir -p .wozka/out seen; python3 -c '
import json
review = json.load(open(".wozka/in/review.json"))
json.dump(review, open("seen/review.json", "w"))
replies = [{"to": c["id"], "repo": c["repo"], "text": "The page has it now."} for c in review["reviewComments"]]
json.dump({"replies": replies, "answer": "Added the page."}, open(".wozka/out/replies.json", "w"))
'; printf 'page\\n' > services/app/app.ts; printf 'Add the page of the export' > .wozka/out/commit.md; ${PULL_REQUEST}`);

/** A factory with the superproject and its two listed submodules in the machine configuration. */
async function superprojectFactory(commands: Record<string, string>, platform: Record<string, string> = {}) {
  const at = await superprojectAtGitHub({ opened: false, files: { [PLATFORM]: { ...IGNORED, ...platform } } });
  const { layout, store, gitHubs } = at;
  await installAgents(layout, at.sbx.program);
  writeFiles(layout.commands, commands);
  at.config([API, APP], 'trigger: { mode: label }\nauthor: { name: Ana Lima, email: ana@acme.example }\n');
  // The release has no way to be pointed at another server than GitHub: its host steps get a `wozka` that knows the stand-in.
  const bin = tempDir();
  writeProgram(join(bin, 'wozka'), `#!/bin/sh\nexport WOZKA_HOME='${layout.home}' WOZKA_TEST_GITHUB_AT='${at.place}'\nexec '${process.execPath}' --no-env-file '${join(import.meta.dir, '..', 'test', 'host-step-main.ts')}' "$@"\n`);
  const archon = { program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout), bin };
  const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...at.options, archon, sbx: at.sbx.program, pollMs: 200, graceMs: 30_000, raiseAgain: false });
  const [out, err]: [string[], string[]] = [[], []];
  const dispatcher = new Dispatcher({ ciAllows: () => true, ...at.options, engine, say: line => err.push(line), out: line => out.push(line), err: line => err.push(line), stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
  stops.push(() => dispatcher.stop());

  const clients = Object.fromEntries(REPOS.map(repo => [repo, new GitHub({ repo, tokens: async () => TOKEN, address: at.address })]));
  const who = { developer: at.platform.people.get('ana')!.id, people: new Set<number>() };
  const readers = REPOS.map((repo): RepoReader => ({
    repo, gitHub: clients[repo]!, store, layout, who, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: line => void err.push(line),
    ...(repo !== PLATFORM && { superproject: PLATFORM }), gitHubOf: other => ({ gitHub: clients[other]!, who }),
  }));
  const poll = async () => {
    for (const reader of readers) await readRepo(reader);
    // Each stand-in has a clock of its own. What is done next comes after everything that was done in any.
    const latest = Math.max(...Object.values(gitHubs).map(one => Date.parse(one.now())));
    for (const one of Object.values(gitHubs)) one.clockTo(latest);
  };
  await poll();
  const pass = async () => {
    await poll();
    await dispatcher.pass();
    await dispatcher.settled();
  };
  /** An issue of the superproject with the trigger, triaged. */
  const triaged = async (workflow: string): Promise<Ref> => {
    const { number } = at.platform.act.issue({ title: 'Export orders', body: 'As a file.', by: 'ana' });
    at.platform.act.label(number, 'wozka', 'ana');
    await pass();
    const ref = { tracker: PLATFORM, key: String(number) };
    expect(latestRun(store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded', routedTo: workflow });
    return ref;
  };
  const show = async (repo: string, branch: string, file: string) => (await gitHubs[repo]!.git.run(['show', `refs/heads/${branch}:${file}`], { accept: [0, 128] })).stdout;
  /** What the superproject points to, on a branch on GitHub. */
  const pointers = async (branch: string) => (await at.platform.git.text(['ls-tree', '-r', `refs/heads/${branch}`])).split('\n').filter(line => line.startsWith('160000 '));
  /** What GitHub does when a person merges. */
  const merge = async (repo: string, number: number) => {
    const { git, pulls, act } = gitHubs[repo]!;
    const pull = pulls.find(one => one.number === number)!;
    const made = (await git.text(['commit-tree', `refs/heads/${pull.head}^{tree}`, '-p', 'refs/heads/main', '-p', `refs/heads/${pull.head}`, '-m', 'merged'], { author: AUTHOR })).trim();
    await git.text(['update-ref', 'refs/heads/main', made]);
    act.merge(number, 'ana');
  };
  /** What is left of a ticket on this machine and on GitHub. */
  const left = (ref: Ref, branch: string) => {
    const workspaces = join(layout.archonHome, 'workspaces');
    return {
      worktrees: worktreesOf(store, ref).length, folder: existsSync(join(layout.worktrees, ref.tracker, ref.key)), sandboxes: allSandboxes(store).length,
      archon: (existsSync(workspaces) ? readdirSync(workspaces) : []).flatMap(kind => readdirSync(join(workspaces, kind))).sort(),
      branches: Promise.all(REPOS.map(async repo => await at.onGitHub(repo, branch))),
    };
  };
  return {
    ...at, out, err, pass, triaged, show, pointers, merge, left,
    stage: (ref: Ref) => findTicket(store, ref)?.stage,
    workflows: (ref: Ref) => runsOf(store, ref).map(({ workflow, state }) => `${workflow} ${state}`),
    seen: (ref: Ref, name: string) => readFileSync(join(layout.worktrees, ref.tracker, ref.key, 'seen', name), 'utf8'),
    open: (repo: string) => gitHubs[repo]!.pulls.filter(({ state }) => state === 'open'),
  };
}

describe('a ticket of a superproject with the real Archon', () => {
  test('bugfix in two repos, a review that needs the third, three merges, the closed issue, and nothing left', async () => {
    const at = await superprojectFactory({ 'triage.md': triageTo('bugfix'), 'bugfix.md': FIX, 'review-change.md': REVIEW, 'review-fix.md': REVIEW_FIX });
    const ref = await at.triaged('bugfix');
    const before = await at.pointers('main');
    await at.pass();
    expect(at.err).toEqual([]);
    expect(at.workflows(ref)).toEqual(['triage succeeded', 'bugfix succeeded']);
    expect(at.stage(ref)).toBe('review');
    const { branch } = worktreesOf(at.store, ref)[0]!;

    // What the agents were told: the repos, and one change for all.
    expect(JSON.parse(at.seen(ref, 'repos.json')) as ReposInput).toMatchObject({ repos: [
      { repo: PLATFORM, mayChange: true }, { repo: API, folder: 'libs/api', mayChange: true }, { repo: APP, folder: 'services/app', mayChange: true },
    ] });
    expect(at.seen(ref, 'change.diff')).toContain('libs/api/src/api.ts');
    expect(at.seen(ref, 'change.diff')).toContain('docs/orders.md');

    // One pull request in each changed repo, which link each other and close nothing.
    expect([at.open(API).length, at.open(PLATFORM).length, at.gitHubs[APP]!.pulls.length]).toEqual([1, 1, 0]);
    const [api, platform] = [at.open(API)[0]!, at.open(PLATFORM)[0]!];
    expect(await at.show(API, branch, 'src/api.ts')).toBe('export\n');
    expect(await at.show(PLATFORM, branch, 'docs/orders.md')).toBe('orders\n');
    expect(await at.pointers(branch)).toEqual(before);
    for (const pull of [api, platform]) {
      expect(pull.body).toContain(`Part of acme/platform#${ref.key}`);
      expect(pull.body).not.toMatch(/closes|fixes|resolves/i);
    }
    expect(platform.body).toContain(`Together with acme/platform-api#${api.number}`);

    // A review in one repo leads to a change in the third, which gets its pull request.
    await at.api.act.review(api.number, 'bob', 'CHANGES_REQUESTED', { body: 'And the page', comments: [{ path: 'src/api.ts', line: 1, body: 'Who calls it?' }] });
    await at.pass();
    expect(at.err).toEqual([]);
    expect(at.workflows(ref).slice(2)).toEqual(['review-fix succeeded']);
    expect(JSON.parse(at.seen(ref, 'review.json')) as ReviewInput).toMatchObject({
      pullRequests: [{ repo: API, number: api.number }, { repo: PLATFORM, number: platform.number }], reviewComments: [{ repo: API }],
    });
    expect(at.open(APP)).toHaveLength(1);
    const app = at.open(APP)[0]!;
    expect(await at.show(APP, branch, 'app.ts')).toBe('page\n');
    expect(at.api.reviewComments.filter(comment => comment.in_reply_to_id != null).map(({ body }) => body)).toEqual(['The page has it now.']);
    expect(at.api.comments.map(({ body }) => body)).toEqual([expect.stringContaining('Added the page.')]);
    // Nobody asked anything there.
    expect(at.platform.comments.filter(({ number }) => number === platform.number)).toEqual([]);
    expect(at.app.comments).toEqual([]);

    // Merged one after the other. The ticket goes on until the last.
    const issue = () => at.platform.issues.find(({ number }) => String(number) === ref.key)!;
    for (const [repo, number] of [[API, api.number], [APP, app.number]] as const) {
      await at.merge(repo, number);
      await at.pass();
      expect(await at.onGitHub(repo, branch)).toBe('');
      expect([at.stage(ref), issue().state]).toEqual(['review', 'open']);
    }
    await at.merge(PLATFORM, platform.number);
    await at.pass();
    expect(at.stage(ref)).toBe('ended');
    expect(issue().state).toBe('closed');
    const { branches, ...here } = at.left(ref, branch);
    expect(here).toEqual({ worktrees: 0, folder: false, sandboxes: 0, archon: [] });
    expect(await branches).toEqual(['', '', '']);
    // Three merges, and no run because of them.
    await at.pass();
    expect(at.workflows(ref)).toEqual(['triage succeeded', 'bugfix succeeded', 'review-fix succeeded']);
  });

  test('a story: the spec in the superproject alone, the build in a submodule too, and the spec closed with both links', async () => {
    const change = 'openspec/changes/add-order-export';
    const at = await superprojectFactory({
      'triage.md': triageTo('story'),
      'story-propose.md': sh(`mkdir -p .wozka/out ${change}/specs/orders; printf '## Why\\n\\nOrders can be exported.\\n' > ${change}/proposal.md; printf '## ADDED Requirements\\n' > ${change}/specs/orders/spec.md; printf -- '- [ ] 1.1 Export\\n' > ${change}/tasks.md; printf 'Propose the export' > .wozka/out/commit.md; printf 'Export orders\\n\\n## Summary\\n\\nAn export.\\n' > .wozka/out/spec-pull-request.md`),
      'story-apply.md': sh(`mkdir -p .wozka/out; printf 'export\\n' > libs/api/src/api.ts; printf -- '- [x] 1.1 Export\\n' > ${change}/tasks.md; printf 'Export the orders' > .wozka/out/commit.md`),
      'story-review.md': sh(`mkdir -p .wozka/out; mv ${change} openspec/changes/archive/2026-12-22-add-order-export; printf 'Archive the export' > .wozka/out/commit.md; ${PULL_REQUEST}`),
    }, { 'openspec/config.yaml': 'schema: spec-driven\n', 'openspec/changes/archive/.gitkeep': '' });
    const ref = await at.triaged('story');
    await at.pass();
    expect(at.err).toEqual([]);
    expect(at.stage(ref)).toBe('spec-approval');
    expect([at.open(PLATFORM).length, at.api.pulls.length, at.app.pulls.length]).toEqual([1, 0, 0]);
    const spec = at.open(PLATFORM)[0]!;
    const { branch } = worktreesOf(at.store, ref)[0]!;
    expect(await at.onGitHub(API, branch)).toBe('');

    at.platform.act.label(spec.number, 'approved', 'ana');
    await at.pass();
    expect(at.err).toEqual([]);
    expect(at.workflows(ref)).toEqual(['triage succeeded', 'story succeeded', 'story-build succeeded']);
    expect(at.stage(ref)).toBe('review');
    const [api, platform] = [at.open(API)[0]!, at.open(PLATFORM)[0]!];
    expect(platform.number).not.toBe(spec.number);
    expect(await at.show(API, branch, 'src/api.ts')).toBe('export\n');
    expect(await at.show(PLATFORM, branch, 'openspec/changes/archive/2026-12-22-add-order-export/tasks.md')).toBe('- [x] 1.1 Export\n');
    expect(at.platform.pulls.find(({ number }) => number === spec.number)).toMatchObject({ state: 'closed', merged: false });
    const last = at.platform.comments.filter(({ number }) => number === spec.number).at(-1)!.body;
    expect(last).toContain(`acme/platform-api/pull/${api.number}`);
    expect(last).toContain(`acme/platform/pull/${platform.number}`);
  });
});
