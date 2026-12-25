import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS, runCli } from '../src/cli.ts';
import { type Command, command } from '../src/cli/command.ts';
import { layoutOf } from '../src/layout.ts';
import { count, pauseOf } from '../src/state/breaker.ts';
import { recordEvent } from '../src/state/events.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicket, type Ref } from '../src/state/tickets.ts';
import { exampleManifest, tempDir } from './helpers.ts';

/** Runs a command in this process. `commands` replaces the real ones. */
async function wozka(args: string[], { commands = COMMANDS, env = {} }: { commands?: readonly Command[]; env?: Record<string, string> } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const context = { manifest: exampleManifest(), env: { PATH: '', ...env }, out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const code = await runCli(args, context, commands);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** Made-up commands, for what no real command does yet. `calls` holds what reached them. */
function madeUp() {
  const calls: unknown[] = [];
  const open = command({
    name: 'open',
    summary: 'Open a thing',
    details: 'Longer text about opening.',
    arguments: [
      { name: 'thing', help: 'What to open' },
      { name: 'place', help: 'Where to open it', optional: true },
    ],
    options: {
      colour: { type: 'string', value: 'name', help: 'The colour to use' },
      json: { type: 'boolean', help: 'Answer in JSON' },
    },
    async run({ values, args }) {
      const colour: string | undefined = values.colour;
      const json: boolean | undefined = values.json;
      // @ts-expect-error An option that was not declared cannot be read.
      values.size;
      calls.push({ colour, json, args });
      return 0;
    },
  });
  const hidden = command({ name: 'hidden', summary: 'Not for users', internal: true, run: async () => 0 });
  const ending = (name: string, run: () => Promise<number>) =>
    command({ name, summary: 'Ends in some way', options: { json: { type: 'boolean', help: 'Answer in JSON' } }, run });
  const failing = ending('failing', async () => {
    throw new Error('the disk is full');
  });
  const failingInside = ending('failing-inside', async () => {
    throw Object.assign(new Error('a program gave a wrong answer'), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' });
  });
  const unsuccessful = ending('unsuccessful', async () => 1);
  return { calls, commands: [open, hidden, failing, failingInside, unsuccessful] };
}

describe('a declared command', () => {
  test.each([
    [['open', 'door'], { args: ['door'] }],
    [['open', 'door', 'here', '--colour', 'red', '--json'], { colour: 'red', json: true, args: ['door', 'here'] }],
    [['open', '--', '--help'], { args: ['--help'] }],
  ] as [string[], object][])('%p reaches the command', async (args, expected) => {
    const { calls, commands } = madeUp();
    expect(await wozka(args, { commands })).toEqual({ code: 0, out: '', err: '' });
    expect(calls).toEqual([expected]);
  });

  test.each([
    [['open'], 'Missing argument <thing>'],
    [['open', 'door', 'here', 'extra'], "Unexpected argument 'extra'"],
    [['open', 'door', '--size'], '--size'],
    [['open', 'door', '--colour'], '--colour'],
    [['open', 'door', '--json=yes'], '--json'],
  ] as [string[], string][])('%p is refused before it runs', async (args, message) => {
    const { calls, commands } = madeUp();
    const { code, out, err } = await wozka(args, { commands });
    expect(code).toBe(2);
    expect(out).toBe('');
    expect(err).toContain(message);
    expect(err).toEndWith('See: wozka help open');
    expect(calls).toEqual([]);
  });

  test('its help is made from the declaration', async () => {
    const { out } = await wozka(['help', 'open'], madeUp());
    expect(out).toBe(`Open a thing

Longer text about opening.

Usage: wozka open <thing> [place] [options]

Arguments:
  thing   What to open
  place   Where to open it

Options:
  --colour <name>   The colour to use
  --json            Answer in JSON
  -h, --help        Show this help`);
  });

  test.each([[['--help']], [['-h']], [['--nope', '--help']], [['a', 'b', 'c', '-h']]])('asking for help never runs it (%p)', async args => {
    const { calls, commands } = madeUp();
    const { code, out, err } = await wozka(['open', ...args], { commands });
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toContain('Usage: wozka open');
    expect(calls).toEqual([]);
  });

  test('an internal one is not listed, and its own help says what it is', async () => {
    const { commands } = madeUp();
    expect((await wozka(['help'], { commands })).out).not.toContain('hidden');
    expect((await wozka(['help', 'hidden'], { commands })).out).toContain('Internal');
  });
});

describe('exit codes', () => {
  test.each([
    ['unsuccessful', 1, ''],
    ['failing', 1, 'Error: the disk is full'],
    ['failing-inside', 1, 'Error: a program gave a wrong answer'],
  ])('%s ends with %p', async (name, code, err) => {
    expect(await wozka([name, '--json'], madeUp())).toEqual({ code, out: '', err });
  });

  test.each([[['frobnicate']], [['help', 'frobnicate']], [['frobnicate', '--help']]])('an unknown command is wrong usage (%p)', async args => {
    expect(await wozka(args)).toEqual({ code: 2, out: '', err: 'Unknown command "frobnicate"\nSee: wozka help' });
  });

  test('a name that every object has is an unknown command too', async () => {
    expect((await wozka(['constructor'])).err).toContain('Unknown command "constructor"');
  });

  test('no command shows the list as an error', async () => {
    const { code, out, err } = await wozka([]);
    expect({ code, out }).toEqual({ code: 2, out: '' });
    expect(err).toBe((await wozka(['help'])).out);
  });
});

describe('the real commands', () => {
  /** What would make a command unreachable or its help misleading. */
  function mistakesIn(commands: readonly Command[]): string[] {
    const names = [...commands.map(({ name }) => name), 'help'];
    const twice = names.filter((name, index) => names.indexOf(name) !== index).map(name => `two commands are called ${name}`);
    const reserved = commands.filter(({ options = {} }) => 'help' in options || 'h' in options);
    return [...twice, ...reserved.map(({ name }) => `${name} declares the reserved option --help or -h`)];
  }

  test('have their own names and leave --help and -h alone', () => {
    expect(mistakesIn(COMMANDS)).toEqual([]);
  });

  test('control: the check finds a name used twice and a reserved option', () => {
    const own = command({ name: 'own', summary: '', options: { help: { type: 'boolean', help: '' } }, run: async () => 0 });
    expect(mistakesIn([...COMMANDS, COMMANDS[0]!, own])).toEqual([
      `two commands are called ${COMMANDS[0]!.name}`,
      'own declares the reserved option --help or -h',
    ]);
  });

  test.each([['help'], ['--help'], ['-h']])('are listed by %s, without the internal one', async form => {
    const { code, out } = await wozka([form]);
    expect(code).toBe(0);
    const listed = [...out.matchAll(/^  (\S+) {3,}\S/gm)].map(match => match[1]);
    expect(listed).toEqual(['version', 'install', 'update', 'shell', 'start', 'spec', 'approve', 'approvals', 'revoke', 'config', 'credential', 'app-key', 'watch', 'status', 'requests', 'mcp', 'resume', 'help']);
  });

  test.each([...COMMANDS.map(({ name }) => name), 'help'])('%s explains itself in the same way in both forms', async name => {
    const asked = await wozka(['help', name]);
    expect(asked).toMatchObject({ code: 0, err: '' });
    expect(asked.out).toContain(`Usage: wozka ${name}`);
    expect(await wozka([name, '--help'])).toEqual(asked);
  });

  test('the help of update names --from', async () => {
    expect((await wozka(['help', 'update'])).out).toContain('--from <place>');
  });

  test.each([
    [['--help', '--json'], ['help']],
    [['-h', '--nope', 'extra'], ['help']],
    [['--nope', '--help'], ['help']],
    [['help', '--nope'], ['help']],
    [['-h', 'update', '--from', 'x'], ['help', 'update']],
    [['help', 'update', '--nope'], ['help', 'update']],
    [['--version', '--help'], ['help', 'version']],
  ] as [string[], string[]][])('%p shows the help of %p, whatever else is given', async (args, plain) => {
    const expected = await wozka(plain);
    expect(expected).toMatchObject({ code: 0, err: '' });
    expect(await wozka(args)).toEqual(expected);
  });

  test('--version is the same as version', async () => {
    const version = await wozka(['version']);
    expect(version).toMatchObject({ code: 0, out: expect.stringContaining('wozka 1.0.0') });
    expect(await wozka(['--version'])).toEqual(version);
  });

  test('version --json prints one JSON document', async () => {
    const { code, out } = await wozka(['version', '--json']);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toHaveProperty('manifest');
  });
});

describe('help and wrong usage leave the factory alone', () => {
  /** A factory folder as an installation leaves it, as far as `update` looks before it writes. */
  function factoryFolder(): string {
    const home = join(tempDir(), 'factory');
    mkdirSync(join(home, 'releases', '1.0.0'), { recursive: true });
    writeFileSync(join(home, 'releases', '1.0.0', 'wozka'), '');
    symlinkSync('releases/1.0.0', join(home, 'current'));
    return home;
  }
  const filesIn = (home: string) => readdirSync(home, { recursive: true }).sort();
  const nowhere = '/nonexistent/release';

  test.each([
    [['update', '--from', nowhere, '--help'], 0],
    [['update', '--nope'], 2],
    [['update', '1.2.0'], 2],
    [['install', '--nope'], 2],
  ] as [string[], number][])('%p', async (args, code) => {
    const home = factoryFolder();
    const before = filesIn(home);
    const result = await wozka(args, { env: { WOZKA_HOME: home } });
    expect(result.code).toBe(code);
    expect(filesIn(home)).toEqual(before);
  });

  test('control: an update that starts does change the folder', async () => {
    const home = factoryFolder();
    const before = filesIn(home);
    expect((await wozka(['update', '--from', nowhere], { env: { WOZKA_HOME: home } })).code).toBe(1);
    expect(filesIn(home)).not.toEqual(before);
  });

  test('help needs no installed factory and creates none', async () => {
    const home = join(tempDir(), 'factory');
    for (const args of [['help'], ['help', 'update'], ['update', '--help'], ['install', '--help']]) {
      expect((await wozka(args, { env: { WOZKA_HOME: home } })).code).toBe(0);
    }
    expect(existsSync(home)).toBe(false);
  });
});

describe('wozka resume', () => {
  const WEBSHOP: Ref = { tracker: 'github.com/acme/webshop', key: '12' };
  const one = { runs: { hour: 5, day: 20 }, comments: { hour: 1, day: 40 } };
  /** A factory with ticket 12 of the webshop, paused for comments when asked, and `waiting` new events. */
  function factory({ paused = true, waiting = 0, more = [] as Ref[] } = {}) {
    const layout = layoutOf(join(tempDir(), 'factory'));
    mkdirSync(layout.home);
    const store = openStore(layout);
    for (const ticket of [WEBSHOP, ...more]) recordTicket(store, ticket);
    if (paused) {
      count(store, WEBSHOP, 'comment', one);
      expect(() => count(store, WEBSHOP, 'comment', one)).toThrow('paused');
    }
    for (let n = 1; n <= waiting; n++) {
      recordEvent(store, { tracker: WEBSHOP.tracker, key: `comment-${n}`, ticket: WEBSHOP, thread: '12', kind: 'comment', actor: 1, happenedAt: '2026-01-05T08:00:00Z', via: 'comment', comment: `comment-${n}` });
    }
    store.close();
    const pause = () => {
      const again = openStore(layout);
      try {
        return pauseOf(again, WEBSHOP);
      } finally {
        again.close();
      }
    };
    return { env: { WOZKA_HOME: layout.home }, pause };
  }

  test('resumed: the pause ends, and it says that three events wait', async () => {
    const at = factory({ waiting: 3 });
    expect(await wozka(['resume', '12'], { env: at.env })).toEqual({ code: 0, out: 'The pause of ticket 12 of github.com/acme/webshop has ended. 3 of its events wait.', err: '' });
    expect(at.pause()).toBeUndefined();
  });

  test('a ticket that is not paused: nothing changes, said with code 0', async () => {
    const at = factory({ paused: false });
    expect(await wozka(['resume', '12'], { env: at.env })).toEqual({ code: 0, out: 'The factory has not paused ticket 12 of github.com/acme/webshop. Nothing was changed.', err: '' });
  });

  test('two repos with the same number: refused as unclear, nothing changes, and it shows how to name the ticket', async () => {
    const at = factory({ more: [{ tracker: 'github.com/acme/backoffice', key: '12' }] });
    const { code, err } = await wozka(['resume', '12'], { env: at.env });
    expect(code).toBe(1);
    expect(err).toContain('There is more than one ticket 12');
    expect(err).toContain('github.com/acme/webshop/12');
    expect(at.pause()?.reason).toBe('comments');
    expect((await wozka(['resume', 'github.com/acme/webshop/12'], { env: at.env })).code).toBe(0);
    expect(at.pause()).toBeUndefined();
  });

  test('a ticket the factory does not have, and no factory at all', async () => {
    const at = factory();
    expect(await wozka(['resume', '13'], { env: at.env })).toMatchObject({ code: 1, err: expect.stringContaining('no open ticket 13') });
    expect(await wozka(['resume', '12'], { env: { WOZKA_HOME: join(tempDir(), 'none') } })).toMatchObject({ code: 1, err: expect.stringContaining('There is no factory in') });
  });

  test('wrong usage ends with code 2, and changes nothing', async () => {
    const at = factory();
    for (const args of [['resume'], ['resume', '12', '13'], ['resume', '--all'], ['resume', '12', '--usage']]) {
      expect((await wozka(args, { env: at.env })).code).toBe(2);
    }
    expect(at.pause()?.reason).toBe('comments');
  });

  test.each(['resume', 'app-key', 'config'])('wozka help %s shows what the README says of it', async command => {
    const { out } = await wozka(['help', command]);
    const readme = readFileSync(join(import.meta.dir, '..', 'README.md'), 'utf8');
    expect(new RegExp(`### \`wozka ${command}\`\\n[^]*?\`\`\`\\n([^]*?)\\n\`\`\``).exec(readme)?.[1]).toBe(out);
  });

  test('its help names the ticket and what happens to the events', async () => {
    const { out } = await wozka(['help', 'resume']);
    expect(out).toContain('Usage: wozka resume [ticket]');
    expect(out).toContain('github.com/acme/webshop/12');
    expect(out).toContain('wait, and are handled afterwards');
  });
});

// Spec developer-spec, "The commands explain themselves". What the actions do is in test/spec-cli.test.ts.
describe('wozka spec', () => {
  test('help: the three actions are listed with what each does', async () => {
    const { code, out } = await wozka(['help', 'spec']);
    expect(code).toBe(0);
    expect(out).toContain('Usage: wozka spec <action> <arguments> [options]');
    const actions = [...out.matchAll(/^ {2}(start|hand-off|drop) (.*?) {2,}(\S.*)$/gm)].map(([, action, args, what]) => [action, args, what!.split(' ').slice(0, 2).join(' ')]);
    expect(actions).toEqual([
      ['start', '<repo> <name>', 'Make a'],
      ['hand-off', '<name>', 'Commit what'],
      ['drop', '<name>', 'End a'],
    ]);
    expect(out).toContain('--json');
    expect(await wozka(['spec', 'hand-off', '--help'])).toEqual(await wozka(['help', 'spec']));
  });

  test.each([
    [['spec'], 'Missing argument <action>'],
    [['spec', 'open', 'export-orders'], "There is no action 'open'"],
    [['spec', 'start', 'github.com/acme/webshop'], 'Missing argument <name> of start'],
    [['spec', 'hand-off'], 'Missing argument <name> of hand-off'],
    [['spec', 'drop', 'export-orders', 'more'], "Unexpected argument 'more'"],
    [['spec', 'start', 'acme/webshop', 'export-orders'], 'is not a repo'],
    [['spec', 'start', 'github.com/acme/webshop', '../export-orders'], 'is no name of a spec'],
    [['spec', 'start', 'github.com/acme/webshop', 'a'.repeat(41)], 'at most 40 characters'],
    [['spec', 'hand-off', 'export-orders', '--all'], '--all'],
  ] as [string[], string][])('wrong usage %p ends with code 2 and changes nothing', async (args, message) => {
    const home = join(tempDir(), 'factory');
    const { code, out, err } = await wozka(args, { env: { WOZKA_HOME: home } });
    expect({ code, out }).toEqual({ code: 2, out: '' });
    expect(err).toContain(message);
    expect(err).toContain('See: wozka help spec');
    expect(existsSync(home)).toBe(false);
  });
});
