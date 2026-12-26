import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionOf } from '../src/platform.ts';
import { defaultsWarnings, readMachineDefaults } from '../src/sandbox-defaults.ts';
import { checkSbx, runSbx } from '../src/sbx.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { machineRule, type SbxStandIn, standInSbx } from './stand-ins.ts';

const read = (options: SbxStandIn) => readMachineDefaults(standInSbx(options).program);

describe('what a machine means for the defaults', () => {
  test.each([
    ['no rule and no telemetry', {}],
    ['exact names, addresses and ranges', { rules: [machineRule(['example.com', 'example.com:443', 'localhost:*', '10.0.0.0/8', '0.0.0.0/0', '2001:db8::1', '[2001:db8::1]:443', '::/0'])] }],
    ['a rule of one sandbox that it does not know', { rules: [machineRule(['example.com'], { scope: 'sandbox:of-the-developer', decision: 'ask' })] }],
    ['a rule of one sandbox', { rules: [machineRule(['**'], { scope: 'sandbox:of-the-developer' })] }],
    ['a rule an organization made inactive', { rules: [machineRule(['**', '*.example.com'], { status: 'inactive (managed)' })] }],
    ['a rule that blocks', { rules: [machineRule(['**', '*.example.com'], { decision: 'deny' })] }],
    ['a fixed SSH agent with forwarding off', { settings: { 'ssh.agentForwardingEnabled': false, 'ssh.agentSocketPath': '/example/agent.sock' } }],
  ] as [string, SbxStandIn][])('%s: every default holds', async (_, options) => {
    const defaults = await read(options);
    expect(defaults).toEqual({ problems: [], openNames: [] });
    expect(defaultsWarnings(defaults)).toEqual([]);
  });

  test.each(['**', '**:443', '**:*', '*.*', '**.*:80'])('every site allowed as %s: a default does not hold', async pattern => {
    const defaults = await read({ rules: [machineRule(['example.com', pattern])] });
    expect(defaults.problems).toEqual([{ reason: expect.stringContaining(`every site (${pattern})`), commands: ['sbx policy rm network --id 0000-example'] }]);
  });

  test('every site allowed by a rule that cannot be removed: the commands are a reset, with what it does', async () => {
    const { problems } = await read({ rules: [machineRule(['**'], { editable: false })] });
    expect(problems).toEqual([{ reason: expect.stringContaining('removes all your sbx rules'), commands: ['sbx policy reset', 'sbx policy init balanced'] }]);
  });

  test.each([{ origin: 'remote', editable: false }, { origin: 'remote' }, { origin: undefined, editable: false }])('every site allowed by a rule that is not local (%j): no command, and who can change it', async fields => {
    const defaults = await read({ rules: [machineRule(['**'], fields)] });
    expect(defaults.problems).toEqual([{ reason: expect.stringContaining('whoever manages'), commands: [] }]);
    expect(defaultsWarnings(defaults)[0]).not.toMatch(/reset|The commands/);
  });

  test('other wildcards: a warning that asks for nothing', async () => {
    const patterns = ['*.example.com', '**.example.com:443', 'api?.example.com', 'api[12].example.com'];
    const defaults = await read({ rules: [machineRule([...patterns, 'example.com']), machineRule(['*.example.net'], { resource_type: 'http', actions: ['http:request:get'] })] });
    expect(defaults).toEqual({ problems: [], openNames: [...patterns, '*.example.net'] });
    const warnings = defaultsWarnings(defaults);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`${patterns.join(', ')}, *.example.net. A program`);
    expect(warnings[0]).toContain('can carry data out. Nothing has to be changed.');
    expect(warnings[0]).not.toContain('will not start');
    expect(defaultsWarnings({ problems: [], openNames: [...patterns, 'a*.example', 'b*.example', 'c*.example'] })[0]).toContain('a*.example and 2 more.');
  });

  test.each([
    ['telemetry on', { 'telemetry.disabled': false }, 'sbx settings set telemetry.disabled true'],
    ['a fixed SSH agent', { 'ssh.agentSocketPath': '/example/agent.sock' }, 'sbx settings unset ssh.agentSocketPath'],
  ] as [string, Record<string, unknown>, string][])('%s: a default does not hold, and the warning shows the commands', async (_, settings, command) => {
    const defaults = await read({ settings });
    expect(defaults.problems).toEqual([{ reason: expect.stringContaining('stops running sandboxes'), commands: [command, 'sbx daemon restart'] }]);
    const [warning] = defaultsWarnings(defaults);
    expect(warning).toContain('sandboxes for tickets will not start on this machine. The commands also affect your own sandboxes.');
    expect(warning).toContain(`\n      ${command}\n      sbx daemon restart`);
    expect(warning).toContain('works only after the restart');
    expect(warning).toContain('cannot see when it is missing');
  });

  test.each([
    ['a rule of another form', { rules: [{ scope: 'global', resource_type: 'network' }] }, 'network rules'],
    ['a decision it does not know', { rules: [machineRule(['example.com'], { decision: 'ask' })] }, 'network rules'],
    ['no telemetry setting', { settings: { 'telemetry.disabled': undefined } }, 'telemetry'],
  ] as [string, SbxStandIn, string][])('%s: a default does not hold', async (_, options, named) => {
    const { problems } = await read(options);
    expect(problems).toEqual([{ reason: expect.stringContaining(named), commands: expect.any(Array) }]);
  });

  test('an sbx that answers something else, or nothing: no default holds', async () => {
    for (const script of ['echo hello', 'echo null', 'echo []', 'echo "no such command" >&2; exit 1']) {
      const { problems } = await readMachineDefaults(writeProgram(join(tempDir(), 'sbx'), `#!/bin/sh\n${script}\n`));
      expect(problems.map(({ reason }) => reason.split('.')[0])).toEqual([
        'sbx did not describe its network rules in a known form', 'sbx did not describe its settings in a known form',
      ]);
      expect(defaultsWarnings({ problems, openNames: [] })[0]).not.toContain('The commands');
    }
  });
});

test('every call to sbx opts out of its telemetry and passes on no SSH agent or key', async () => {
  const dir = tempDir();
  const program = writeProgram(join(dir, 'sbx'), `#!/bin/sh\n/usr/bin/env > '${join(dir, 'env')}'\necho '{"client": {"version": "v0.56.0"}}'\n`);
  const planted = { SSH_AUTH_SOCK: '/example/agent.sock', SBX_NO_TELEMETRY: '0', GH_TOKEN: 'example' };
  const before = { ...process.env };
  Object.assign(process.env, planted);
  try {
    for (const call of [() => runSbx(program, ['ls']), () => checkSbx([], { ...process.env, PATH: dir })]) {
      await call();
      const names = readFileSync(join(dir, 'env'), 'utf8').trim().split('\n').filter(line => !/^(PWD|SHLVL|_|OLDPWD)=/.test(line)).map(line => line.split('=')[0]);
      // On Linux those of the session that runs the tests too: test/platform.test.ts says which.
      expect(names.sort()).toEqual(['HOME', 'PATH', 'SBX_NO_TELEMETRY', ...Object.keys(sessionOf(process.env)).sort()]);
      expect(readFileSync(join(dir, 'env'), 'utf8')).toContain('SBX_NO_TELEMETRY=1\n');
    }
  } finally {
    for (const name of Object.keys(planted)) delete process.env[name];
    Object.assign(process.env, before);
  }
});
