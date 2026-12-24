// When a run may use Codex (spec codex-steps, "Codex only where the developer switched it on" and "Nothing stored"), with the stand-ins of
// test/engine-at.ts. The check of a workflow is in test/workflow-check.test.ts, and whole runs with the real Archon in e2e/codex.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CodexSignIn } from '../src/agents.ts';
import { EngineRefused } from '../src/engine/engine.ts';
import { codexProgram } from '../src/layout.ts';
import { CodexTalk, NOT_STARTED } from '../src/sandbox/codex-talk.ts';
import { latestRun } from '../src/state/runs.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { dispatchAt } from './dispatch-at.ts';
import { type At, engineAt } from './engine-at.ts';
import { commit } from './git-repos.ts';
import { REPO, TICKET } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const agent = (id: string, more = '') => `  - id: ${id}\n${more}    prompt: Do it.\n`;
const workflow = (name: string, nodes: string, more = '') => `name: ${name}\ndescription: For a test.\n${more}nodes:\n${nodes}`;
const reviewed = (name: string, more = '') => workflow(name, agent('code') + agent('review', '    depends_on: [code]\n    provider: codex\n'), more);
const OFF = 'your machine configuration has no key `codex`. Nothing was started.';
/** Each sign-in, what sbx then has, and the command that stores it. */
const SIGN_INS = [['chatgpt', 'plan', 'sbx secret set openai --oauth'], ['api-key', 'key', 'sbx secret set openai']] as const;

const box = (at: At) => findSandbox(at.store, TICKET, 'work')!;
/** What the step adds to a refusal of OpenAI. */
function explained(codexErrorInfo: unknown, signIn: CodexSignIn): string {
  const talk = new CodexTalk();
  talk.signIn = signIn;
  const { on } = talk.fromSandbox(JSON.stringify({ method: 'turn/completed', params: { turn: { error: { message: 'No.', codexErrorInfo } } } }));
  return (JSON.parse(on!).params.turn.error.message as string).slice('No. '.length);
}
/** What was done to a sandbox so far: made, run in, or given other sites. */
const done = (at: At) => at.at.sbx.calls().filter(call => /^(create|run|exec|policy (allow|deny|rm))/.test(call));
/** What Archon was told of Codex, as the program in its place gets it. */
const told = (at: Pick<At, 'mark'>) => (existsSync(at.mark('told')) ? readFileSync(at.mark('told'), 'utf8') : undefined);
const looks = (at: Pick<At, 'mark' | 'step'>, name: string) => at.step(name, `printf '<%s>' "$WOZKA_CODEX" > "${at.mark('told')}"`);

/** Tries to start a run, which has to be refused: nothing started or counted, nothing left behind, and the sandbox as it was. */
async function refused(at: At, name = 'build'): Promise<EngineRefused> {
  looks(at, name);
  const id = at.event();
  const before = { box: box(at), done: done(at) };
  const error = await at.start(id, name).then(() => { throw new Error('It was not refused'); }, (error: Error) => error);
  expect(error).toBeInstanceOf(EngineRefused);
  expect(at.isNew(id)).toBe(true);
  expect(latestRun(at.store, TICKET)).toBeUndefined();
  expect(at.store.transaction(db => db.query("SELECT count(*) AS runs FROM activity WHERE kind = 'run'").get())).toEqual({ runs: 0 });
  expect(at.archonDb()).not.toContain('run=');
  expect(told(at)).toBeUndefined();
  expect(readdirSync(at.layout.runs)).toEqual([]);
  expect({ box: box(at), done: done(at) }).toEqual(before);
  return error as EngineRefused;
}
/** Starts a run, which has to succeed, and returns what Archon was told of Codex. */
async function ran(at: At, name = 'build'): Promise<string | undefined> {
  looks(at, name);
  rmSync(at.mark('told'), { force: true });
  expect(await at.start(at.event(), name)).toMatchObject({ started: true, run: { state: 'succeeded', workflow: name } });
  return told(at);
}

describe('switched on', () => {
  test.each(SIGN_INS)('with codex: %s and that sign-in in sbx: the run starts, its sandbox gets Codex, and Archon is told', async (signIn, openai) => {
    const at = await engineAt();
    at.workflow('build', reviewed('build'));
    at.config(`codex: ${signIn}\n`);
    at.at.sbx.change({ openai });
    const { name } = box(at);
    expect(box(at).codex).toBe(false);
    expect(await ran(at)).toBe('<yes>');
    expect(box(at).codex).toBe(true);
    // One without Codex is not changed, but made again.
    expect(box(at).name).not.toBe(name);
  });

  test('after an update by a release that did not know Codex, the program that Archon starts for it is written before the run', async () => {
    const at = await engineAt();
    at.workflow('build', reviewed('build'));
    at.config('codex: api-key\n');
    at.at.sbx.change({ openai: 'key' });
    rmSync(codexProgram(at.layout), { force: true });
    await ran(at);
    expect(readFileSync(codexProgram(at.layout), 'utf8')).toContain('/../current/wozka" agent-step --agent codex');
  });

  test('a run without a step for Codex needs no sign-in to OpenAI, gets no Codex in its sandbox, and Archon is not told', async () => {
    const at = await engineAt();
    at.config('codex: chatgpt\n');
    const before = box(at);
    expect(await ran(at)).toBe('<>');
    expect(box(at)).toEqual(before);
  });

  test('after a run with Codex, one without keeps the sandbox, and Archon is not told', async () => {
    const at = await engineAt();
    at.workflow('review', reviewed('review'));
    at.config('codex: api-key\n');
    at.at.sbx.change({ openai: 'key' });
    expect(await ran(at, 'review')).toBe('<yes>');
    const made = box(at);
    expect(await ran(at)).toBe('<>');
    expect(box(at)).toEqual(made);
  });
});

describe('not switched on', () => {
  test("escape: a repo's approved workflow with a step for Codex: refused, with the step and the key named. Control: with the key it runs", async () => {
    const at = await engineAt();
    at.at.sbx.change({ openai: 'plan' });
    await commit(at.at.upstream.dir, { '.archon/workflows/build.yaml': reviewed('build') });
    await at.publish();
    await at.at.approveBase();
    const { check, message } = await refused(at);
    expect(check).toBe('config');
    expect(message).toStartWith(`The step review of the workflow build is for Codex, and ${OFF}`);
    expect(message).toContain('wozka config set codex chatgpt, or api-key');
    at.config('codex: chatgpt\n');
    expect(await ran(at)).toBe('<yes>');
  });

  test('only a child workflow has the step: refused too. Control: with the key it runs', async () => {
    const at = await engineAt();
    at.at.sbx.change({ openai: 'key' });
    at.workflow('build', workflow('build', agent('code') + '  - id: next\n    depends_on: [code]\n    workflow: check\n'));
    at.workflow('check', reviewed('check'));
    const { check, message } = await refused(at);
    expect(check).toBe('config');
    expect(message).toStartWith(`The step review of the workflow check (started by build) is for Codex, and ${OFF}`);
    at.config('codex: api-key\n');
    expect(await ran(at)).toBe('<yes>');
  });

  test('a provider for the whole workflow counts', async () => {
    const at = await engineAt();
    at.workflow('build', workflow('build', agent('code'), 'provider: codex\n'));
    expect((await refused(at)).message).toStartWith(`The step code of the workflow build is for Codex, and ${OFF}`);
  });
});

describe('a default model that Archon looks up in its settings, beside a step for Codex', () => {
  const settings = (model: string) => `assistants:\n  claude:\n    model: '${model}'\n`;
  const ready = async () => {
    const at = await engineAt();
    at.at.sbx.change({ openai: 'key' });
    at.config('codex: api-key\n');
    at.workflow('build', reviewed('build'));
    return at;
  };

  test("escape: in the repo's approved settings: refused, with the agent named. Control: the model itself, and a workflow without Codex", async () => {
    const at = await ready();
    const publish = async (model: string) => {
      await commit(at.at.upstream.dir, { '.archon/config.yaml': settings(model) });
      await at.publish();
      await at.at.approveBase();
    };
    for (const model of ['@review', 'large']) {
      await publish(model);
      const { check, message } = await refused(at);
      expect(check).toBe('config');
      expect(message).toContain("the repo's .archon/config.yaml has a default model for claude");
    }
    at.workflow('plain', workflow('plain', agent('code')));
    expect(await ran(at, 'plain')).toBe('<>');
    await publish('example-model');
    expect(await ran(at)).toBe('<yes>');
  });

  test("in the developer's own settings of Archon: refused too", async () => {
    const at = await ready();
    writeFileSync(join(at.archonHome, 'config.yaml'), settings('@review'));
    expect((await refused(at)).message).toContain('has a default model for claude');
  });
});

describe('no sign-in stored', () => {
  test.each(SIGN_INS)('with codex: %s and nothing in sbx: refused, with the command. Control: once it is stored, the run starts', async (signIn, openai, command) => {
    const at = await engineAt();
    at.workflow('build', reviewed('build'));
    at.config(`codex: ${signIn}\n`);
    const { check, message } = await refused(at);
    expect(check).toBe('config');
    expect(message).toContain(`codex: ${signIn}`);
    expect(message).toEndWith(command);
    at.at.sbx.change({ openai });
    expect(await ran(at)).toBe('<yes>');
  });
});

test('a triage with a step for Codex: refused, also where Codex is switched on', async () => {
  const at = await engineAt();
  at.at.sbx.change({ openai: 'key' });
  at.config('codex: api-key\n');
  at.workflow('triage', workflow('triage', agent('judge', '    provider: codex\n')));
  const { check, message } = await refused(at, 'triage');
  expect(check).toBe('workflow');
  expect(message).toContain('triage runs on Claude Code only');
});

test('a failed step of Codex: the first line of the message, which wozka watch shows, has the reason in the words of the factory and nothing else of the output', async () => {
  const at = await engineAt();
  at.workflow('review', reviewed('review'));
  at.config('codex: api-key\nlimits: { runs: { hour: 50, day: 50 } }\n');
  at.at.sbx.change({ openai: 'key' });
  const limit = 'The limit of the OpenAI account resets at 2030-03-17T17:46:40.000Z.';
  const firstLine = async (name: string, said: string) => {
    at.step(name, `echo '${said}'; exit 3`);
    const result = await at.start(at.event(), name);
    expect(result).toMatchObject({ started: true, run: { state: 'failed' } });
    return result.started ? result.error!.message.split('\n')[0] : undefined;
  };
  expect(await firstLine('review', `planted before. ${limit} planted after`)).toBe(`The run of review failed. ${limit}`);
  // Controls: words of an agent in the place of the time, and a run without a step for Codex.
  expect(await firstLine('review', 'The limit of the OpenAI account resets at planted.')).toBe('The run of review failed.');
  expect(await firstLine('build', limit)).toBe('The run of build failed.');
  // The others, as Archon passes them on.
  const { off, unnamed, settings } = NOT_STARTED;
  const refusals = (['chatgpt', 'api-key'] as const).map(signIn => explained({ httpConnectionFailed: { httpStatusCode: 401 } }, signIn));
  for (const reason of [off, settings, ...refusals, explained('usageLimitExceeded', 'api-key')]) expect(await firstLine('review', `planted before. ${reason} planted after`)).toBe(`The run of review failed. ${reason}`);
  expect(await firstLine('build', `planted. ${unnamed} planted`)).toBe(`The run of build failed. ${unnamed}`);
});

test('wozka watch says each reason once, the event stays new, and the work starts at the pass after the developer did what it says', async () => {
  const at = await dispatchAt();
  at.answerWith('bugfix');
  const { number, ref } = at.issue();
  at.gitHub.act.label(number, 'wozka', 'ana');
  await at.pass();
  at.workflow('bugfix', reviewed('bugfix', 'tags: [ticket]\n'));
  looks(at, 'bugfix');
  const said = () => at.err.filter(line => line.startsWith(`${REPO} #${number}: nothing was started.`));
  await at.pass();
  await at.pass();
  expect(said()).toEqual([expect.stringContaining('The step review of the workflow bugfix is for Codex')]);
  at.config('codex: api-key\n');
  await at.pass();
  await at.pass();
  expect(said()).toEqual([expect.anything(), expect.stringContaining('sbx secret set openai')]);
  expect(at.workflows(ref)).toEqual([{ workflow: 'triage', state: 'succeeded' }]);
  at.at.sbx.change({ openai: 'key' });
  await at.pass();
  expect(at.workflows(ref)).toEqual([{ workflow: 'triage', state: 'succeeded' }, { workflow: 'bugfix', state: 'succeeded' }]);
  expect(told(at)).toBe('<yes>');
  expect(said()).toHaveLength(2);
});
