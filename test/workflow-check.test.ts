// The check of a workflow before a run (spec workflow-source), on plain files. Names are made up.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ALLOWED_KINDS, ALLOWED_STEP_KEYS, ALLOWED_WORKFLOW_KEYS, ARCHON_KIND_KEYS, ARCHON_STEP_KEYS, ARCHON_STEP_KINDS, ARCHON_WORKFLOW_KEYS, checkWorkflow,
  WorkflowRefused,
} from '../src/engine/workflows.ts';
import { tempDir } from './helpers.ts';

/** A folder for a run with these workflows (as objects or as text) and commands. */
function source(workflows: Record<string, unknown>, commands: string[] = []): string {
  const folder = tempDir();
  mkdirSync(join(folder, '.archon', 'workflows'), { recursive: true });
  mkdirSync(join(folder, '.archon', 'commands'), { recursive: true });
  for (const [name, content] of Object.entries(workflows)) {
    writeFileSync(join(folder, '.archon', 'workflows', `${name}.yaml`), typeof content === 'string' ? content : JSON.stringify(content));
  }
  for (const name of commands) writeFileSync(join(folder, '.archon', 'commands', `${name}.md`), 'Do it.\n');
  return folder;
}

const flow = (name: string, nodes: unknown[], more: Record<string, unknown> = {}) => ({ name, ...more, nodes });
const agent = (id: string, more: Record<string, unknown> = {}) => ({ id, prompt: 'Fix the bug.', ...more });

/** The message of the refusal, which must be a WorkflowRefused. */
function refusal(folder: string, name: string): string {
  try {
    checkWorkflow(folder, name);
  } catch (error) {
    expect(error).toBeInstanceOf(WorkflowRefused);
    return (error as Error).message;
  }
  throw new Error('It was not refused');
}

describe('no step beside an agent step', () => {
  test('a child workflow beside an agent step: the workflow, both steps and the rule are named', () => {
    const folder = source({
      build: flow('build', [agent('fix'), { id: 'publish', workflow: 'ship' }]),
      ship: flow('ship', [{ id: 'push', bash: 'git push' }]),
    });
    const message = refusal(folder, 'build');
    for (const part of ['build', '`publish`', '`fix`', 'at the same time', 'depend on']) expect(message).toContain(part.replaceAll('`', ''));
    expect(message).toContain('Nothing was started');
  });

  test('a host step beside an agent step in a child workflow: the child workflow and both steps are named', () => {
    const folder = source({
      build: flow('build', [agent('fix'), { id: 'next', workflow: 'ship', depends_on: ['fix'] }]),
      ship: flow('ship', [agent('describe'), { id: 'push', bash: 'git push' }]),
    });
    const message = refusal(folder, 'build');
    expect(message).toContain('ship');
    expect(message).toContain('started by build');
    expect(message).toContain('host step push');
    expect(message).toContain('agent step describe');
  });

  test('a host step beside an agent step in the workflow itself', () => {
    const folder = source({ build: flow('build', [agent('fix'), { id: 'lint', bash: 'npm run lint' }]) });
    expect(refusal(folder, 'build')).toContain('host step lint');
  });

  test('one after the other is allowed, either way round', () => {
    const folder = source({
      build: flow('build', [{ id: 'prepare', bash: 'npm ci' }, agent('fix', { depends_on: ['prepare'] }), { id: 'next', workflow: 'ship', depends_on: ['fix'] }]),
      ship: flow('ship', [{ id: 'push', bash: 'git push' }]),
    });
    checkWorkflow(folder, 'build');
  });

  test('an order through a step in between counts', () => {
    const folder = source({
      build: flow('build', [agent('fix'), agent('test', { depends_on: ['fix'] }), { id: 'push', bash: 'git push', depends_on: ['test'] }]),
    });
    checkWorkflow(folder, 'build');
  });

  test('two agent steps beside each other are allowed', () => {
    checkWorkflow(source({ build: flow('build', [agent('one'), agent('two')]) }), 'build');
  });

  test('a command is an agent step too', () => {
    const folder = source({ build: flow('build', [{ id: 'review', command: 'review' }, { id: 'push', bash: 'git push' }]) }, ['review']);
    expect(refusal(folder, 'build')).toContain('agent step review');
  });
});

describe('a child workflow with an agent step is an agent step', () => {
  test('beside a host step of the workflow that starts it: refused', () => {
    const folder = source({
      build: flow('build', [{ id: 'fix', workflow: 'work' }, { id: 'push', bash: 'git push' }]),
      work: flow('work', [agent('code')]),
    });
    const message = refusal(folder, 'build');
    expect(message).toContain('host step push');
    expect(message).toContain('child workflow fix, which has an agent step');
  });

  test('beside another child workflow: refused, also when the agent step is deeper down', () => {
    const folder = source({
      build: flow('build', [{ id: 'fix', workflow: 'outer' }, { id: 'ship', workflow: 'push' }]),
      outer: flow('outer', [{ id: 'in', workflow: 'work' }]),
      work: flow('work', [agent('code')]),
      push: flow('push', [{ id: 'push', bash: 'git push' }]),
    });
    expect(refusal(folder, 'build')).toContain('child workflow fix, which has an agent step');
  });

  test('one after the other is allowed; child workflows without agent steps may run beside each other', () => {
    checkWorkflow(source({
      build: flow('build', [{ id: 'fix', workflow: 'work' }, { id: 'push', bash: 'git push', depends_on: ['fix'] }]),
      work: flow('work', [agent('code')]),
    }), 'build');
    checkWorkflow(source({
      build: flow('build', [{ id: 'a', workflow: 'push' }, { id: 'b', workflow: 'push' }, { id: 'c', bash: 'git status' }]),
      push: flow('push', [{ id: 'push', bash: 'git push' }]),
    }), 'build');
  });
});

describe('nothing that runs after a failed step', () => {
  test('a child workflow after a step with all_done: refused, though its own rule is the default', () => {
    const folder = source({
      build: flow('build', [agent('fix'), { id: 'note', bash: 'echo done', depends_on: ['fix'], trigger_rule: 'all_done' }, { id: 'ship', workflow: 'push', depends_on: ['note'] }]),
      push: flow('push', [{ id: 'push', bash: 'git push' }]),
    });
    const message = refusal(folder, 'build');
    expect(message).toContain('step ship starts a child workflow after the step note');
    expect(message).toContain('trigger_rule: all_done');
  });

  test('a child workflow with all_done: the step and the rule are named', () => {
    const folder = source({
      build: flow('build', [agent('fix'), { id: 'report', workflow: 'ship', depends_on: ['fix'], trigger_rule: 'all_done' }]),
      ship: flow('ship', [{ id: 'push', bash: 'git push' }]),
    });
    const message = refusal(folder, 'build');
    expect(message).toContain('report');
    expect(message).toContain('trigger_rule: all_done');
  });

  test('every rule but all_success is refused for a child workflow, and all_success is allowed', () => {
    for (const rule of ['one_success', 'none_failed_min_one_success', 'all_done']) {
      const folder = source({
        build: flow('build', [agent('fix'), { id: 'next', workflow: 'ship', depends_on: ['fix'], trigger_rule: rule }]),
        ship: flow('ship', [{ id: 'push', bash: 'git push' }]),
      });
      expect(refusal(folder, 'build')).toContain(rule);
    }
    checkWorkflow(
      source({
        build: flow('build', [agent('fix'), { id: 'next', workflow: 'ship', depends_on: ['fix'], trigger_rule: 'all_success' }]),
        ship: flow('ship', [{ id: 'push', bash: 'git push' }]),
      }),
      'build'
    );
  });

  test('a rule that Archon does not know is refused', () => {
    expect(refusal(source({ build: flow('build', [agent('fix', { trigger_rule: 'always' })]) }), 'build')).toContain('trigger_rule');
  });
});

describe('no output of a step in the script of a host step', () => {
  test('refused in every form Archon replaces, also quoted', () => {
    for (const script of ['echo $fix.output', 'echo "$fix.output"', 'x=$fix.output.title; echo "$x"', 'echo $LOOP_PREV.fix.output', 'cat <<EOF\n$fix.output\nEOF']) {
      const message = refusal(source({ build: flow('build', [agent('fix'), { id: 'post', bash: script, depends_on: ['fix'] }]) }), 'build');
      expect(message).toContain('host step post');
      expect(message).toContain('.wozka/out/');
    }
  });

  test('an agent step may use it, and a host step may read a file', () => {
    checkWorkflow(source({ build: flow('build', [agent('fix'), agent('describe', { prompt: 'Describe $fix.output', depends_on: ['fix'] }), { id: 'post', bash: 'wozka host-step comment --text .wozka/out/comment.md', depends_on: ['describe'] }]) }), 'build');
  });
});

describe('no MCP file from the run\'s folder', () => {
  test('an mcp file: the step is named', () => {
    const message = refusal(source({ build: flow('build', [agent('fix', { mcp: '.mcp.json' })]) }), 'build');
    expect(message).toContain('step fix');
    expect(message).toContain('`mcp`');
  });

  test('also as a path with optional', () => {
    expect(refusal(source({ build: flow('build', [agent('fix', { mcp: { path: '.mcp.json', optional: true } })]) }), 'build')).toContain('`mcp`');
  });
});

describe('only what is on the list', () => {
  const refusedFor = (step: Record<string, unknown>) => refusal(source({ build: flow('build', [step]) }), 'build');

  test('Archon\'s own wait: approval or wait', () => {
    for (const key of ['approval', 'wait']) {
      const message = refusedFor({ id: 'ask', [key]: { message: 'Go on?' } });
      expect(message).toContain('step ask');
      expect(message).toContain(`\`${key}\``);
      expect(message).toContain('may not use');
    }
  });

  test('steps hidden in a step: loop_group or include', () => {
    for (const key of ['loop_group', 'include']) {
      const message = refusedFor({ id: 'many', [key]: 'other' });
      expect(message).toContain('step many');
      expect(message).toContain(`\`${key}\``);
    }
  });

  test('every kind of Archon\'s that is not on the list', () => {
    for (const kind of ARCHON_STEP_KINDS.filter(kind => !(kind in ALLOWED_KINDS))) expect(refusedFor({ id: 'x', [kind]: 'y' })).toContain(`\`${kind}\``);
  });

  test('a child workflow in a worktree of Archon\'s, or fanned out', () => {
    for (const [key, value] of [['isolation', 'worktree'], ['fan_out', { items: ['a'] }]] as const) {
      const message = refusal(
        source({ build: flow('build', [{ id: 'child', workflow: 'ship', [key]: value }]), ship: flow('ship', [{ id: 'push', bash: 'git push' }]) }),
        'build'
      );
      expect(message).toContain('step child');
      expect(message).toContain(`\`${key}\``);
    }
  });

  test('hooks of a step', () => {
    const message = refusedFor(agent('fix', { hooks: { PreToolUse: [] } }));
    expect(message).toContain('step fix');
    expect(message).toContain('`hooks`');
  });

  test('a key of the whole workflow: worktree or sandbox', () => {
    for (const key of ['worktree', 'sandbox']) {
      const message = refusal(source({ build: flow('build', [agent('fix')], { [key]: { enabled: false } }) }), 'build');
      expect(message).toContain('build');
      expect(message).toContain(`\`${key}\``);
      expect(message).toContain('at the top');
    }
  });

  test('every key of Archon\'s that is not on the list, of a step and of the workflow', () => {
    for (const key of ARCHON_STEP_KEYS.filter(key => !ALLOWED_STEP_KEYS.includes(key))) expect(refusedFor(agent('fix', { [key]: 1 }))).toContain(`\`${key}\``);
    for (const key of ARCHON_WORKFLOW_KEYS.filter(key => !ALLOWED_WORKFLOW_KEYS.includes(key))) {
      expect(refusal(source({ build: flow('build', [agent('fix')], { [key]: 1 }) }), 'build')).toContain(`\`${key}\``);
    }
  });

  test('a key of another kind is refused: timeout on an agent step, with on a host step', () => {
    expect(refusedFor(agent('fix', { timeout: 60 }))).toContain('`timeout`');
    expect(refusedFor({ id: 'lint', bash: 'npm run lint', with: {} })).toContain('`with`');
    for (const key of ARCHON_KIND_KEYS) expect(refusedFor(agent('fix', { [key]: 1 }))).toContain(`\`${key}\``);
  });

  test('keys that are on the list are allowed', () => {
    const folder = source({
      build: flow(
        'build',
        [
          { id: 'prepare', bash: 'npm ci', timeout: 600 },
          agent('fix', { depends_on: ['prepare'], model: 'sonnet', context: 'fresh', retry: { max_attempts: 2 } }),
          { id: 'stop', cancel: 'Nothing to do', depends_on: ['fix'], when: "$fix.output == 'none'" },
        ],
        { description: 'Fixes a bug', tags: ['bug'] }
      ),
    });
    checkWorkflow(folder, 'build');
  });
});

describe('the agents of a workflow', () => {
  const codex = (id: string, more: Record<string, unknown> = {}) => agent(id, { provider: 'codex', ...more });
  const found = (workflows: Record<string, unknown>, name = 'build', commands: string[] = []) => {
    const { agents, codexStep } = checkWorkflow(source(workflows, commands), name);
    return { agents: [...agents].sort(), codexStep };
  };

  test('without a provider a step is for Claude Code, and no step for Codex is named', () => {
    expect(checkWorkflow(source({ build: flow('build', [agent('fix')]) }), 'build')).toEqual({ agents: new Set(['claude']) });
    expect(found({ build: flow('build', [agent('fix', { provider: 'claude' })]) })).toEqual({ agents: ['claude'], codexStep: undefined });
  });

  test('a workflow with no agent step has no agent, also with a provider for the whole workflow', () => {
    expect(found({ build: flow('build', [{ id: 'push', bash: 'git push' }], { provider: 'codex' }) })).toEqual({ agents: [], codexStep: undefined });
  });

  test('both agents, for a prompt and a command: the first step for Codex in the file is named', () => {
    const steps = [agent('code'), { id: 'review', command: 'review', provider: 'codex', depends_on: ['code'] }, codex('again', { depends_on: ['review'] })];
    expect(found({ build: flow('build', steps) }, 'build', ['review'])).toEqual({ agents: ['claude', 'codex'], codexStep: 'the step review of the workflow build' });
  });

  test('a provider for the whole workflow counts for its agent steps, and the one of a step wins', () => {
    expect(found({ build: flow('build', [agent('code', { provider: 'claude' }), agent('review')], { provider: 'codex' }) })).toEqual({ agents: ['claude', 'codex'], codexStep: 'the step review of the workflow build' });
    expect(found({ build: flow('build', [agent('one'), agent('two')], { provider: 'codex' }) }).agents).toEqual(['codex']);
    expect(found({ build: flow('build', [agent('one'), codex('two')], { provider: 'claude' }) }).codexStep).toBe('the step two of the workflow build');
  });

  test('the agents of child workflows count, at any depth, and the message says which workflow has the step', () => {
    const inner = { outer: flow('outer', [{ id: 'in', workflow: 'check' }]), check: flow('check', [codex('review')]) };
    expect(found({ build: flow('build', [agent('code'), { id: 'next', workflow: 'outer', depends_on: ['code'] }]), ...inner })).toEqual({
      agents: ['claude', 'codex'],
      codexStep: 'the step review of the workflow check (started by build → outer)',
    });
  });

  test('a child workflow does not get the provider of the workflow or the step that starts it', () => {
    const ship = flow('ship', [agent('describe')]);
    expect(found({ build: flow('build', [{ id: 'next', workflow: 'ship', provider: 'codex' }], { provider: 'codex' }), ship })).toEqual({ agents: ['claude'], codexStep: undefined });
  });

  test('a child workflow with only a step for Codex is an agent step too', () => {
    const folder = source({ build: flow('build', [{ id: 'look', workflow: 'check' }, { id: 'push', bash: 'git push' }]), check: flow('check', [codex('review')]) });
    expect(refusal(folder, 'build')).toContain('child workflow look, which has an agent step');
  });

  test('what is hidden in the id of a step is shown in the text', () => {
    expect(found({ build: flow('build', [codex('re\u202eview\n')]) }).codexStep).toBe('the step re\\u{202e}view\\u{a} of the workflow build');
  });
});

describe('only the two agents', () => {
  test('another provider of a step: the step and the two agents are named, and its value is not repeated', () => {
    for (const step of [agent('fix', { provider: 'pi' }), { id: 'fix', command: 'review', provider: 'pi' }, { id: 'fix', bash: 'ls', provider: 'pi' }]) {
      const message = refusal(source({ build: flow('build', [step]) }, ['review']), 'build');
      for (const part of ['the step fix has a `provider`', '`claude`', '`codex`', 'Nothing was started']) expect(message).toContain(part);
      expect(message).not.toMatch(/\bpi\b/);
    }
  });

  test('another provider for the whole workflow, also when each step names one that is allowed', () => {
    const message = refusal(source({ build: flow('build', [agent('fix', { provider: 'claude' })], { provider: 'pi' }) }), 'build');
    for (const part of ['workflow build', 'it has a `provider`', '`claude`', '`codex`']) expect(message).toContain(part);
  });

  test('in a child workflow', () => {
    const message = refusal(source({ build: flow('build', [{ id: 'next', workflow: 'ship' }]), ship: flow('ship', [agent('describe', { provider: 'pi' })]) }), 'build');
    expect(message).toContain('workflow ship (started by build)');
    expect(message).toContain('step describe');
  });

  test('a provider that is no text, is empty or is written in another way', () => {
    for (const provider of [null, '', 1, true, ['codex'], { codex: true }, 'Codex', ' codex', 'toString']) {
      expect(refusal(source({ build: flow('build', [agent('fix', { provider })]) }), 'build')).toContain('step fix has a `provider`');
      expect(refusal(source({ build: flow('build', [agent('fix')], { provider }) }), 'build')).toContain('it has a `provider`');
    }
  });
});

describe('no option that Codex ignores', () => {
  const OPTIONS = { allowed_tools: ['Read'], denied_tools: ['Write', 'Edit'], fallbackModel: 'sonnet', maxBudgetUsd: 2 };

  test('escape: a reviewer meant only to read. Control: without the key the step is allowed', () => {
    const review = (more: Record<string, unknown>) => source({ build: flow('build', [agent('code'), agent('review', { provider: 'codex', depends_on: ['code'], ...more })]) });
    const message = refusal(review({ denied_tools: ['Write', 'Edit'] }), 'build');
    for (const part of ['the step review', '`denied_tools`, which Codex would not follow', 'Nothing was started']) expect(message).toContain(part);
    expect(checkWorkflow(review({}), 'build').codexStep).toBe('the step review of the workflow build');
  });

  test('each of the four, empty too, for a step that names Codex, one that gets it from its workflow, and one of a child workflow', () => {
    for (const [key, value] of [...Object.entries(OPTIONS), ['allowed_tools', []], ['denied_tools', null]] as const) {
      const folders = [
        source({ build: flow('build', [agent('review', { provider: 'codex', [key]: value })]) }),
        source({ build: flow('build', [agent('review', { [key]: value })], { provider: 'codex' }) }),
        source({ build: flow('build', [{ id: 'next', workflow: 'check' }]), check: flow('check', [agent('review', { provider: 'codex', [key]: value })]) }),
      ];
      for (const folder of folders) {
        const message = refusal(folder, 'build');
        expect(message).toContain('the step review');
        expect(message).toContain(`\`${key}\``);
      }
    }
  });

  test('a step of Claude Code in the same workflow may have them', () => {
    const code = agent('code', { provider: 'claude', ...OPTIONS });
    expect(checkWorkflow(source({ build: flow('build', [code, agent('review')], { provider: 'codex' }) }), 'build').agents).toEqual(new Set(['claude', 'codex']));
  });

  test('none of them can stand at the top, where it would count for a step for Codex', () => {
    for (const [key, value] of Object.entries(OPTIONS)) {
      expect(refusal(source({ build: flow('build', [agent('review', { provider: 'codex' })], { [key]: value }) }), 'build')).toContain(`\`${key}\` at the top`);
    }
  });
});

describe('no model beside a step for Codex that can stand for the other agent', () => {
  const LOOKED_UP = ['@review', ' @Review', 'small', 'medium', 'large', ['@review', 'opus'], ['opus', '@review'], ['@review', 'large']];
  const reviewed = (code: unknown, more: Record<string, unknown> = {}) => ({ build: flow('build', [code, agent('review', { provider: 'codex', depends_on: ['code'] })], more) });

  test('escape: a step of Claude Code that may not write, with an alias. Control: the same step in a workflow of Claude Code only, and with the model itself', () => {
    for (const model of LOOKED_UP) {
      const code = agent('code', { provider: 'claude', model, denied_tools: ['Write'] });
      const message = refusal(source(reviewed(code)), 'build');
      for (const part of ['it has a step for Codex', 'the step code of the workflow build names a `model`', 'Name the model itself', 'Nothing was started']) expect(message).toContain(part);
      expect(checkWorkflow(source({ build: flow('build', [code]) }), 'build').agents).toEqual(new Set(['claude']));
    }
    for (const model of ['opus', 'example-large', 'a@b', ['opus', 'sonnet']]) checkWorkflow(source(reviewed(agent('code', { model }))), 'build');
  });

  test('of the step for Codex itself', () => {
    expect(refusal(source({ build: flow('build', [agent('review', { provider: 'codex', model: 'large' })]) }), 'build')).toContain('the step review of the workflow build names a `model`');
    checkWorkflow(source({ build: flow('build', [agent('review', { provider: 'codex', model: 'example' })]) }), 'build');
  });

  test('at the top, where it counts for the steps that name none. Control: not when each names its own, or without a step for Codex', () => {
    const top = { model: '@review' };
    expect(refusal(source(reviewed(agent('code'), top)), 'build')).toContain('the step code of the workflow build names a `model`');
    checkWorkflow(source({ build: flow('build', [agent('code', { model: 'opus' }), agent('review', { provider: 'codex', model: 'example' })], top) }), 'build');
    checkWorkflow(source({ build: flow('build', [agent('code')], top) }), 'build');
  });

  test('with one of the two in a child workflow, either way round. Control: the child workflow alone', () => {
    const start = (child: string) => ({ id: 'next', workflow: child, depends_on: ['first'] });
    const alias = agent('first', { model: '@review' });
    const codex = agent('first', { provider: 'codex' });
    expect(refusal(source({ build: flow('build', [alias, start('check')]), check: flow('check', [codex]) }), 'build')).toContain('the step first of the workflow build names');
    const other = source({ build: flow('build', [codex, start('work')]), work: flow('work', [alias]) });
    expect(refusal(other, 'build')).toContain('the step first of the workflow work (started by build) names');
    checkWorkflow(other, 'work');
  });
});

describe('no step of Codex in a triage', () => {
  const judge = (more: Record<string, unknown> = {}) => agent('judge', more);

  test('the triage of the developer with a step for Codex: refused. Control: the same steps under another name are allowed', () => {
    for (const [steps, more] of [[[judge({ provider: 'codex' })], {}], [[judge()], { provider: 'codex' }]] as const) {
      const message = refusal(source({ triage: flow('triage', [...steps], more) }), 'triage');
      for (const part of ['the step judge', 'triage runs on Claude Code only', 'Nothing was started']) expect(message).toContain(part);
      expect(checkWorkflow(source({ build: flow('build', [...steps], more) }), 'build').agents).toEqual(new Set(['codex']));
    }
  });

  test('in a child workflow of the triage. Control: the same child workflow of another one is allowed', () => {
    const children = { outer: flow('outer', [{ id: 'in', workflow: 'look' }]), look: flow('look', [judge({ provider: 'codex' })]) };
    const message = refusal(source({ triage: flow('triage', [{ id: 'next', workflow: 'outer' }]), ...children }), 'triage');
    expect(message).toContain('workflow look (started by triage → outer)');
    expect(message).toContain('triage runs on Claude Code only');
    expect(checkWorkflow(source({ build: flow('build', [{ id: 'next', workflow: 'outer' }]), ...children }), 'build').agents).toEqual(new Set(['codex']));
  });

  test('a triage on Claude Code is allowed, also with a provider for Codex at the top that no step gets', () => {
    expect(checkWorkflow(source({ triage: flow('triage', [judge({ provider: 'claude' })], { provider: 'codex' }) }), 'triage')).toEqual({ agents: new Set(['claude']) });
  });
});

describe('fail closed on what is not known', () => {
  test('a key that a later Archon added: named, and said that it cannot be checked', () => {
    const message = refusal(source({ build: flow('build', [agent('fix', { sandbox_profile: 'open' })]) }), 'build');
    expect(message).toContain('step fix');
    expect(message).toContain('`sandbox_profile`');
    expect(message).toContain('cannot check it');
  });

  test('a step of no kind, or of several', () => {
    expect(refusal(source({ build: flow('build', [{ id: 'empty' }]) }), 'build')).toContain('exactly one of');
    expect(refusal(source({ build: flow('build', [{ id: 'both', prompt: 'Fix.', bash: 'ls' }]) }), 'build')).toContain('exactly one of');
  });

  test('a missing child workflow: named', () => {
    const message = refusal(source({ build: flow('build', [{ id: 'next', workflow: 'archon-assist' }]) }), 'build');
    expect(message).toContain('archon-assist');
    expect(message).toContain('not among the workflows');
  });

  test('an unknown workflow: named', () => {
    expect(refusal(source({}), 'deploy')).toContain('deploy');
  });

  test('a missing command: named', () => {
    expect(refusal(source({ build: flow('build', [{ id: 'review', command: 'review' }]) }), 'build')).toContain('command review');
  });

  test('a file it cannot read as a workflow', () => {
    for (const content of ['nodes: [', '- a list\n', 'just text\n', '']) expect(refusal(source({ build: content }), 'build')).toContain('build');
  });

  test('a workflow whose name is not its file\'s', () => {
    expect(refusal(source({ build: flow('deploy', [agent('fix')]) }), 'build')).toContain('Name the file after the workflow');
  });

  test('another file that names a workflow of the run: refused, because Archon finds a workflow by that name', () => {
    const folder = source({
      build: flow('build', [agent('fix'), { id: 'next', workflow: 'review', depends_on: ['fix'] }]),
      review: flow('review', [{ id: 'look', bash: 'git diff' }]),
      zz: flow('review', [{ id: 'look', script: 'x' }]),
    });
    const message = refusal(folder, 'build');
    expect(message).toContain('zz.yaml');
    expect(message).toContain('Name the file after the workflow');
  });

  test('a key that an object has from JavaScript is no kind of step', () => {
    for (const key of ['toString', 'constructor', 'valueOf']) {
      expect(refusal(source({ build: `name: build\nnodes:\n  - id: fix\n    ${key}: x\n    prompt: Fix.\n` }), 'build')).toContain(key);
    }
    expect(refusal(source({ build: 'name: build\nnodes:\n  - id: fix\n    toString: 1\n    script: x\n' }), 'build')).toContain('fix');
  });

  test('no steps, two steps of one id, an unknown dependency and steps in a circle', () => {
    expect(refusal(source({ build: flow('build', []) }), 'build')).toContain('no list of steps');
    expect(refusal(source({ build: flow('build', [agent('fix'), agent('fix')]) }), 'build')).toContain('two steps');
    expect(refusal(source({ build: flow('build', [agent('fix', { depends_on: ['ghost'] })]) }), 'build')).toContain('ghost');
    expect(refusal(source({ build: flow('build', [agent('a', { depends_on: ['b'] }), agent('b', { depends_on: ['a'] })]) }), 'build')).toContain('circle');
    expect(refusal(source({ build: flow('build', [agent('fix', { depends_on: 'prepare' })]) }), 'build')).toContain('depends_on');
  });

  test('a cycle of child workflows', () => {
    const folder = source({
      build: flow('build', [{ id: 'next', workflow: 'ship' }]),
      ship: flow('ship', [{ id: 'back', workflow: 'build' }]),
    });
    expect(refusal(folder, 'build')).toContain('starts itself');
  });

  test('a name that is not plain, for a workflow, a child and a command', () => {
    expect(refusal(source({}), '../build')).toContain('not a plain name');
    expect(refusal(source({ build: flow('build', [{ id: 'next', workflow: '../ship' }]) }), 'build')).toContain('not a plain name');
    expect(refusal(source({ build: flow('build', [{ id: 'review', command: '../review' }]) }), 'build')).toContain('not a plain name');
  });

  test('a file read as Archon reads it: with Windows line ends', () => {
    checkWorkflow(source({ build: 'name: build\r\nnodes:\r\n  - id: fix\r\n    prompt: Fix it.\r\n' }), 'build');
  });

  test('a file that is too large', () => {
    expect(refusal(source({ build: `name: build\n# ${'x'.repeat(300_000)}\nnodes: [{ id: fix, prompt: Fix. }]\n` }), 'build')).toContain('larger than');
  });
});

describe('messages hold no text of the file beyond names', () => {
  const SECRET = 'TOKEN_ghp_0000example';

  test('the text of a step, a value and a broken file are not repeated', () => {
    const messages = [
      refusal(source({ build: flow('build', [agent('fix', { prompt: SECRET, hooks: SECRET })]) }), 'build'),
      refusal(source({ build: flow('build', [agent('fix', { prompt: SECRET }), { id: 'push', bash: SECRET }]) }), 'build'),
      refusal(source({ build: flow('build', [agent('fix', { trigger_rule: SECRET })]) }), 'build'),
      refusal(source({ build: flow('build', [agent('fix', { provider: SECRET })]) }), 'build'),
      refusal(source({ build: flow('build', [agent('fix')], { provider: SECRET }) }), 'build'),
      refusal(source({ build: flow('build', [agent('fix', { provider: 'codex', fallbackModel: SECRET })]) }), 'build'),
      refusal(source({ build: flow('build', [agent('fix', { provider: 'codex', model: `@${SECRET}` })]) }), 'build'),
      refusal(source({ build: `name: build\nnodes: [ ${SECRET}` }), 'build'),
      refusal(source({ build: `name: build\nnodes:\n  - id: fix\n    prompt: "${SECRET}\n` }), 'build'),
    ];
    for (const message of messages) expect(message).not.toContain(SECRET);
  });
});
