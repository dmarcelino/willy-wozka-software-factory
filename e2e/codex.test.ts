// Steps of Codex with the real Archon and the compiled factory, beside steps of Claude Code. Scripts stand in for both agents
// (test/stand-in-codex.py, test/stand-in-claude.py) and another program for sbx, so this needs no Docker and uses no model:
// docs/testing.md says how to run it. The step alone is in test/codex-step.test.ts, and when a run may start in test/engine-codex.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Archon } from '../src/archon.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { writeSource } from '../src/engine/workflows.ts';
import { claudeProgram, type Layout } from '../src/layout.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { latestRun } from '../src/state/runs.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { usageOf } from '../src/state/usage.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { LSOF, tempDir, writeProgram } from '../test/helpers.ts';
import type { Sbx } from '../test/stand-ins.ts';
import { ticketAtGitHub } from '../test/ticket-at-github.ts';
import { REPO, TICKET, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';
import { bugfixFactory, FILES as BUGFIX_FILES, FIX } from './bugfix-factory.ts';

setDefaultTimeout(600_000);

const CODEX = join(import.meta.dir, '..', 'test', 'stand-in-codex.py');
const IGNORED = 'started.jsonl\nstarted-codex.jsonl\nanswered.jsonl\nseen/\n';

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
const factories: { layout: Layout; sbx: Sbx }[] = [];
/** Every program of a factory has its folder, or that of its sbx, in what it was started with: the sandboxes are there too. */
const programs = () => factories.flatMap(({ layout, sbx }) => [layout.home, sbx.dir]).flatMap(folder => Bun.spawnSync(['/usr/bin/pgrep', '-fl', folder]).stdout.toString().trim().split('\n').filter(Boolean));
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  // Nothing is left that could hold a port either.
  const deadline = Date.now() + 10_000;
  while (programs().length > 0 && Date.now() < deadline) await Bun.sleep(100);
  const left = programs();
  factories.length = 0;
  expect(left).toEqual([]);
});

const until = async (done: () => boolean, ms = 120_000) => {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('It did not come to that');
    await Bun.sleep(100);
  }
};
const lines = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []);
const after = (id?: string) => (id === undefined ? '' : `    depends_on: [${id}]\n`);
const prompt = (id: string, text: string, more = '', then?: string) => `  - id: ${id}\n${after(then)}${more}    prompt: |\n      ${text}\n`;
const codex = (id: string, text: string, then?: string, more = '') => prompt(id, text, `    provider: codex\n${more}`, then);
const host = (id: string, script: string, then?: string) => `  - id: ${id}\n${after(then)}    bash: |\n      ${script}\n`;

/** One ticket, the real Archon and the compiled factory, with Codex switched on, and an engine for the developer's workflow `own`. */
async function codexFactory(nodes: string) {
  const made = await ticketAtGitHub({ files: { 'README.md': 'example\n', '.gitignore': IGNORED } });
  stops.push(made.gitHub.stop);
  const { at, folder } = made;
  const { layout, store, sbx } = at;
  factories.push({ layout, sbx });
  await installAgents(layout, sbx.program);
  sbx.change({ openai: 'plan' });
  writeFileSync(layout.config, `projects:\n  - repo: ${REPO}\ncodex: chatgpt\n`, { mode: 0o600 });
  writeFiles(layout.workflows, { 'own.yaml': `name: own\ndescription: For a test.\nnodes:\n${nodes}` });
  const place = { program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) };
  const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...made.options, archon: place, sbx: sbx.program, pollMs: 200, graceMs: 30_000 });
  let n = 0;
  return {
    at, folder, layout, store, engine, place,
    start: () => {
      const key = `comment-${7000 + ++n}`;
      recordEvent(store, { tracker: TICKET.tracker, key, ticket: TICKET, thread: TICKET.key, kind: 'comment', actor: 501, happenedAt: made.gitHub.now(), via: 'comment', comment: key });
      return engine.start({ event: eventsOf(store, TICKET).find(found => found.key === key)!.id, workflow: 'own', wish: { repo: REPO, title: 'Cart' } });
    },
    /** Archon alone on the same workflow and worktree, without the engine and its settings for a run. */
    alone: async (more: Partial<ConstructorParameters<typeof Archon>[0]>) => {
      const source = tempDir();
      writeSource(layout, source);
      return await new Archon({ ...place, sbx: sbx.program, ...more }).run(['workflow', 'run', 'own', '--cwd', folder, '--no-worktree', '--workflow-source', source], 120_000);
    },
    has: (file: string) => existsSync(join(folder, file)),
    said: (file: string) => readFileSync(join(folder, file), 'utf8'),
    /** How often Codex was started. */
    started: () => lines(join(folder, 'started-codex.jsonl')).length,
    running: async () => (await at.driver.list()).filter(box => box.running).map(({ name }) => name),
  };
}
const SUCCEEDED = { started: true, run: { state: 'succeeded' } };
const FAILED = { started: true, run: { state: 'failed' } };

const CHANGE = 'openspec/changes/add-order-export';
const ARCHIVED = 'openspec/changes/archive/2026-12-20-add-order-export';
const command = (what: string, script: string) => `${what}\n\nSH{mkdir -p .wozka/out; ${script}}SH\n`;
/** The factory's `story-build`, with a review by Codex before that of Claude Code. */
const STORY_BUILD = `name: story-build
description: Builds the approved spec of a story, with a review by Codex.
nodes:
${[
  ['started', `bash: '"$WOZKA_BIN/wozka" host-step status --to started'`],
  ['apply', 'provider: claude', 'command: story-apply'],
  ['commit', `bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'`],
  ['update', `bash: '"$WOZKA_BIN/wozka" host-step update'`],
  ['second-look', 'provider: codex', 'command: second-look'],
  ['review', 'provider: claude', 'command: story-review'],
  ['commit-review', `bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'`],
  ['push', `bash: '"$WOZKA_BIN/wozka" host-step push'`],
  ['pull-request', `bash: '"$WOZKA_BIN/wozka" host-step pull-request --text .wozka/out/pull-request.md'`],
  ['close-spec', `bash: '"$WOZKA_BIN/wozka" host-step close-spec'`],
  ['in-review', `bash: '"$WOZKA_BIN/wozka" host-step status --to review'`],
].map(([id, ...rest], index, all) => `  - id: ${id}\n${after(all[index - 1]?.[0])}${rest.map(line => `    ${line}\n`).join('')}`).join('')}`;

describe('Codex beside Claude Code', () => {
  test('a story: Codex reviews between two steps of Claude Code, up to the pull request', async () => {
    const at = await bugfixFactory(stops, { '.gitignore': IGNORED });
    factories.push({ layout: at.layout, sbx: at.at.sbx });
    at.at.sbx.change({ openai: 'plan' });
    appendFileSync(at.layout.config, 'codex: chatgpt\n');
    writeFiles(at.layout.workflows, { 'story-build.yaml': STORY_BUILD });
    at.commands({
      'triage.md': `Triage.\n\nSH{printf 'New.' > ../answer/why.md; printf '{"workflow": "story", "why": "why.md"}' > ../answer/answer.json}SH\n`,
      'openspec-setup.md': command('Set it up.', "mkdir -p openspec/specs openspec/changes/archive; printf 'schema: spec-driven\\n' > openspec/config.yaml; touch openspec/specs/.gitkeep openspec/changes/archive/.gitkeep"),
      'story-propose.md': command('Write the spec.', `mkdir -p ${CHANGE}/specs/orders; printf 'Export.\\n' > ${CHANGE}/proposal.md; printf '## ADDED Requirements\\n' > ${CHANGE}/specs/orders/spec.md; printf -- '- [ ] 1.1 Export\\n' > ${CHANGE}/tasks.md; printf 'Propose the export' > .wozka/out/commit.md; printf 'Export orders\\n\\n## Summary\\n\\nAn export.\\n' > .wozka/out/spec-pull-request.md`),
      'story-apply.md': command('Build it.', `printf 'export orders\\n' > export.ts; printf -- '- [x] 1.1 Export\\n' > ${CHANGE}/tasks.md; printf 'Export the orders' > .wozka/out/commit.md`),
      'second-look.md': command('Review it.', "printf 'Codex read: ' > .wozka/out/second-look.md; cat export.ts >> .wozka/out/second-look.md"),
      'story-review.md': command('Take the review in.', `mkdir -p seen openspec/specs/orders; cp .wozka/out/second-look.md seen/; printf 'export orders by date\\n' > export.ts; cp ${CHANGE}/specs/orders/spec.md openspec/specs/orders/; mv ${CHANGE} ${ARCHIVED}; printf 'Archive the export' > .wozka/out/commit.md; printf 'Export orders\\n\\n## Summary\\n\\nAn export.\\n' > .wozka/out/pull-request.md`),
    });
    const { number } = at.gitHub.act.issue({ title: 'Export orders', body: 'Let the shop export its orders.', by: 'ana' });
    const ref: Ref = { tracker: REPO, key: String(number) };
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('spec-approval');
    // The factory's own workflows need no Codex, so the sandbox has none yet.
    expect(findSandbox(at.store, ref, 'work')!.codex).toBe(false);
    at.gitHub.act.label(at.gitHub.pulls[0]!.number, 'approved', 'ana');
    await at.pass();
    expect(at.err).toEqual([]);
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'story-build', state: 'succeeded' });
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    expect(findSandbox(at.store, ref, 'work')!.codex).toBe(true);
    // Codex saw what the first step made, and the step after it what Codex wrote.
    expect(readFileSync(join(at.worktreeOf(ref), 'seen', 'second-look.md'), 'utf8')).toBe('Codex read: export orders\n');
    expect(lines(join(at.worktreeOf(ref), 'started-codex.jsonl'))).toHaveLength(1);
    const { branch } = findWorktree(at.store, ref)!;
    expect(at.gitHub.pulls.find(pull => pull.head === branch)).toMatchObject({ title: 'Export orders', draft: false, state: 'open' });
    expect(await at.onGitHub(ref, 'export.ts')).toBe('export orders by date\n');
    expect(await at.onGitHub(ref, '.wozka/out/second-look.md')).toBe('');
    expect(usageOf(at.store, ref).map(({ model }) => model).sort()).toEqual(['example', 'example-codex']);
  });

  test('a second step of Codex continues the conversation of the first. Control: one that does not ask for it knows nothing of it', async () => {
    const at = await codexFactory([
      codex('first', 'The word is teapot.'),
      codex('second', 'SH{echo "[$EARLIER]" > second.txt}SH', 'first', '    context: { resume: first }\n'),
      codex('third', 'SH{echo "[$EARLIER]" > third.txt}SH', 'second', '    context: fresh\n'),
    ].join(''));
    expect(await at.start()).toMatchObject(SUCCEEDED);
    expect(at.said('second.txt')).toContain('The word is teapot.');
    expect(at.said('third.txt')).toBe('[]\n');
    // Three steps, each counted once.
    expect(usageOf(at.store, TICKET)).toEqual([{ model: 'example-codex', input: 9, output: 15, cacheRead: 21, cacheWrite: 33 }]);
  });
});

/** Leaves the name of the agent that runs it in the file `ran`: only the stand-in for Codex sets EARLIER. */
const WHO = 'SH{if [ -n "${EARLIER+set}" ]; then echo codex; else echo claude; fi >> ran}SH';

describe('a step that names no provider', () => {
  const NODES = prompt('plain', WHO) + codex('review', WHO, 'plain');

  test('runs Claude Code, with both agents packed', async () => {
    const at = await codexFactory(NODES);
    expect(await at.start()).toMatchObject(SUCCEEDED);
    expect(at.said('ran')).toBe('claude\ncodex\n');
  });

  test("also when the repo's approved settings say Codex. Control: without the engine's file for the run, Archon follows them", async () => {
    const at = await codexFactory(NODES);
    writeFiles(at.folder, { '.archon/config.yaml': 'assistant: codex\n' });
    at.at.approveWorktree();
    expect(await at.start()).toMatchObject(SUCCEEDED);
    expect(at.said('ran')).toBe('claude\ncodex\n');
    const { code, stdout, stderr } = await at.alone({ runsCodex: true });
    expect({ code, said: code === 0 ? '' : stdout + stderr }).toEqual({ code: 0, said: '' });
    expect(at.said('ran')).toBe('claude\ncodex\ncodex\ncodex\n');
  });
});

test('a model that is an alias for Codex, in a workflow that names no step for it: the step fails and Codex does not run. Control: an alias for Claude Code', async () => {
  const at = await codexFactory(prompt('work', WHO, "    provider: claude\n    model: '@review'\n"));
  const alias = (provider: string) => {
    writeFiles(at.folder, { '.archon/config.yaml': `aliases:\n  '@review':\n    provider: ${provider}\n    model: example\n` });
    at.at.approveWorktree();
  };
  alias('codex');
  const result = await at.start();
  expect(result).toMatchObject(FAILED);
  expect(result.started && result.error?.message.split('\n')[0]).toContain('No step of this workflow names `provider: codex`');
  expect([at.started(), at.has('ran')]).toEqual([0, false]);
  alias('claude');
  expect(await at.start()).toMatchObject(SUCCEEDED);
  expect([at.started(), at.said('ran')]).toEqual([0, 'claude\n']);
});

test('escape: a tool on the host. Control: without the factory between the two, Archon gets the request and answers it', async () => {
  const asks = { id: 'planted-1', method: 'item/tool/call', params: { tool: 'host', arguments: {} } };
  const at = await codexFactory(codex('review', `SAY{${JSON.stringify(asks)}}SAY`));
  const answers = () => lines(join(at.folder, 'answered.jsonl'));
  expect(await at.start()).toMatchObject(SUCCEEDED);
  const byFactory = { id: 'planted-1', error: { code: -32601, message: 'The factory does not pass item/tool/call on from a sandbox' } };
  expect(answers()).toEqual([byFactory]);

  // The stand-in itself, on this machine. The factory answers whether somebody is signed in, and here a few lines do.
  const between = join(tempDir(), 'between.py');
  writeFileSync(between, `import json, subprocess, sys
codex = subprocess.Popen(sys.argv[1:], stdin=subprocess.PIPE, text=True)
for line in sys.stdin:
    asked = json.loads(line)
    if asked.get("method") == "account/read":
        print(json.dumps({"id": asked["id"], "result": {"account": None, "requiresOpenaiAuth": False}}), flush=True)
    else:
        codex.stdin.write(line)
        codex.stdin.flush()
codex.stdin.close()
sys.exit(codex.wait())
`);
  const bare = writeProgram(join(tempDir(), 'codex'), `#!/bin/sh\ncd '${at.folder}' && HOME='${tempDir()}' exec /usr/bin/python3 '${between}' '${CODEX}' "$@"\n`);
  const { code, stdout, stderr } = await at.alone({ codex: bare });
  expect({ code, said: code === 0 ? '' : stdout + stderr }).toEqual({ code: 0, said: '' });
  expect(answers()).toHaveLength(2);
  expect(answers()[1]).toMatchObject({ id: 'planted-1' });
  expect(answers()[1]).not.toEqual(byFactory);
});

test('Codex changed the .git file: the step fails, the file is as it was, the sandbox is gone, and the next host step does not run', async () => {
  const at = await codexFactory(codex('review', "SH{echo 'gitdir: /planted' > .git}SH") + host('next', 'touch host-ran', 'review'));
  const text = at.at.gitFile();
  expect(await at.start()).toMatchObject(FAILED);
  expect(at.started()).toBe(1);
  expect(at.has('host-ran')).toBe(false);
  expect(at.at.gitFile()).toBe(text);
  expect(await at.at.driver.list()).toEqual([]);
});

test('a cancel during a step of Codex: nothing listens while it works, nothing in the sandbox runs once it is reported, and no later step starts', async () => {
  const at = await codexFactory(codex('review', 'SH{while :; do echo x >> beat; sleep 0.05; done}SH') + host('next', 'touch host-ran', 'review'));
  const run = at.start();
  await until(() => at.has('beat'));
  const pids = programs().map(line => line.split(' ')[0]!);
  expect(pids.length).toBeGreaterThan(0);
  expect(Bun.spawnSync([LSOF, '-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', pids.join(',')]).stdout.toString()).toBe('');
  expect(await at.engine.cancel(TICKET)).toMatchObject({ cancelled: true });
  const beats = at.said('beat').length;
  expect(await at.running()).toEqual([]);
  expect(await run).toMatchObject({ started: true, run: { state: 'cancelled' } });
  await Bun.sleep(500);
  expect(at.said('beat').length).toBe(beats);
  expect(at.has('host-ran')).toBe(false);
});

const inThreeHours = Math.floor(Date.now() / 1000) + 3 * 3600;
const plan = (usedPercent: number) => `LIMITS{${JSON.stringify({ primary: { usedPercent, windowDurationMins: 300, resetsAt: inThreeHours }, secondary: null })}}LIMITS`;
const refusal = (message: string, codexErrorInfo: unknown) => `ERROR{${JSON.stringify({ message, codexErrorInfo })}}ERROR`;
test.each([
  ['a used up plan, with its reset', plan(100) + refusal('You have hit your usage limit.', 'usageLimitExceeded'), `The limit of the OpenAI account resets at ${new Date(inThreeHours * 1000).toISOString()}.`],
  ['no credit left', plan(42) + refusal('Quota exceeded.', 'usageLimitExceeded'), 'The limit of the OpenAI account is reached, or it has no credit left. Codex reported no time of a reset.'],
  ['a refused sign-in', refusal('Incorrect API key provided: sk-made***6789.', { httpConnectionFailed: { httpStatusCode: 401 } }), 'OpenAI refused the sign-in to your ChatGPT plan that sbx has. An API key that is stored too is used in its place: remove it with sbx secret rm openai, and sign in again with sbx secret set openai --oauth.'],
])('%s: the run fails and does not wait, wozka watch says why without a key, and the ticket gets the comment', async (_, says, why) => {
  const at = await bugfixFactory(stops, { '.gitignore': IGNORED, 'cart.ts': BUGFIX_FILES['cart.ts'] });
  factories.push({ layout: at.layout, sbx: at.at.sbx });
  at.at.sbx.change({ openai: 'plan' });
  appendFileSync(at.layout.config, 'codex: chatgpt\n');
  const { ref, number } = await at.routed();
  writeFiles(at.layout.workflows, {
    'bugfix.yaml': `name: bugfix\ndescription: With a review by Codex.\ntags: [ticket]\nnodes:\n  - id: fix\n    provider: claude\n    command: bugfix\n${codex('second-look', says, 'fix')}`,
  });
  at.commands({ 'bugfix.md': FIX() });
  await at.pass();
  expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'failed', waitsUntil: null });
  expect(at.err.filter(line => line.startsWith(`${REPO} #${number}`))).toEqual([`${REPO} #${number}: bugfix failed. The run of bugfix failed. ${why}`]);
  expect(at.gitHub.comments.filter(({ body }) => body.startsWith(WORK_FAILED_COMMENT))).toHaveLength(1);
  // Only a limit of the Claude plan holds back other runs.
  expect(at.store.transaction(db => db.query('SELECT name FROM plan_limit').all())).toEqual([]);
});
