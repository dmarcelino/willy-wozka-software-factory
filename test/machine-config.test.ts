import { describe, expect, test } from 'bun:test';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkConfig, ConfigError, EXAMPLE, readMachineConfig } from '../src/config/machine.ts';
import { tempDir } from './helpers.ts';

const write = (text: string, mode = 0o600) => {
  const path = join(tempDir(), 'config.yaml');
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
};
const refusal = (text: string): string => {
  try {
    readMachineConfig(write(text));
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error('It was not refused');
};

describe('one file, owned by the developer', () => {
  test('without a file, the smallest one that works is shown', () => {
    const path = join(tempDir(), 'config.yaml');
    expect(() => readMachineConfig(path)).toThrow(EXAMPLE);
    expect(checkConfig(Bun.YAML.parse(EXAMPLE))).toMatchObject({ projects: [{ repo: 'github.com/acme/webshop', people: ['rui-acme'] }] });
  });

  test('one that others can change is refused, with the command that fixes it', () => {
    for (const mode of [0o620, 0o602, 0o666]) {
      const path = write('projects: [{ repo: github.com/acme/webshop }]', mode);
      expect(() => readMachineConfig(path)).toThrow(`chmod go-w ${path}`);
    }
    expect(readMachineConfig(write('projects: [{ repo: github.com/acme/webshop }]', 0o644)).projects).toHaveLength(1);
  });

  test('the factory never writes it', () => {
    const path = write('projects: [{ repo: github.com/acme/webshop }]');
    const before = readFileSync(path, 'utf8');
    readMachineConfig(path);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });
});

describe('what it holds so far', () => {
  test('only a repo gives the defaults, and nobody but the developer', () => {
    expect(readMachineConfig(write('projects:\n  - repo: github.com/acme/webshop\n'))).toEqual({
      projects: [{ repo: 'github.com/acme/webshop', people: [] }],
      trigger: { label: 'wozka', mode: 'label+assignee' }, labels: { approved: 'approved' }, interval: 30,
    });
  });

  test('every key', () => {
    const text = 'projects:\n  - repo: github.com/acme/webshop\n    people: [rui-acme, Rui-Acme, ana-acme]\ntrigger: { label: factory, mode: label }\nlabels: { approved: ok }\ninterval: 60\n';
    expect(readMachineConfig(write(text))).toEqual({
      projects: [{ repo: 'github.com/acme/webshop', people: ['rui-acme', 'ana-acme'] }],
      trigger: { label: 'factory', mode: 'label' }, labels: { approved: 'ok' }, interval: 60,
    });
  });

  test('the examples in docs/configuration.md pass the check', () => {
    const doc = readFileSync(join(import.meta.dir, '../docs/configuration.md'), 'utf8');
    const examples = [...doc.matchAll(/```yaml\n([\s\S]*?)```/g)].map(([, text]) => text!);
    expect(examples).toHaveLength(2);
    expect(examples[0]).toBe(EXAMPLE);
    for (const text of examples) expect(checkConfig(Bun.YAML.parse(text)).projects.length).toBeGreaterThan(0);
  });
});

describe('mistakes are refused, not guessed', () => {
  test('a misspelt key is named with its project', () => {
    const message = refusal('projects:\n  - repo: github.com/acme/webshop\n    peple: [rui-acme]\n');
    expect(message).toContain('`peple`');
    expect(message).toContain('github.com/acme/webshop');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\nintervall: 30\n')).toContain('`intervall`');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ntrigger: { lable: x }\n')).toContain('`lable`');
  });

  test('the dedicated account is not available yet', () => {
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ntrigger: { mode: account }\n')).toContain('not available yet');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ntrigger: { mode: assignee }\n')).toContain('`label+assignee` or `label`');
  });

  test('values of the wrong kind, a repo twice, labels and intervals', () => {
    expect(refusal('projects: github.com/acme/webshop\n')).toContain('`projects`');
    expect(refusal('projects: []\n')).toContain('at least one project');
    expect(refusal('projects: [{ people: [ana] }]\n')).toContain('has no `repo`');
    expect(refusal('projects: [{ repo: gitlab.com/acme/webshop }]\n')).toContain('is not a repo');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }, { repo: github.com/Acme/WebShop }]\n')).toContain('twice');
    expect(refusal('projects: [{ repo: github.com/acme/webshop, people: rui }]\n')).toContain('has to be a list');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ntrigger: { label: "" }\n')).toContain('`trigger.label`');
    expect(refusal(`projects: [{ repo: github.com/acme/webshop }]\nlabels: { approved: ${'x'.repeat(51)} }\n`)).toContain('at most 50');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ntrigger: { label: Ship }\nlabels: { approved: ship }\n')).toContain('have to differ');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ninterval: 9\n')).toContain('at least 10');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ninterval: 12.5\n')).toContain('whole number');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ninterval: "30"\n')).toContain('`interval`');
    expect(refusal('- one\n- two\n')).toContain('map of keys');
    expect(refusal('projects: [\n')).toContain('no YAML');
  });
});

describe('people are GitHub logins', () => {
  test('an email address is refused with a message that asks for the login', () => {
    const message = refusal('projects: [{ repo: github.com/acme/webshop, people: [ana@acme.example] }]\n');
    expect(message).toContain('ana@acme.example');
    expect(message).toContain('GitHub login');
    expect(message).toContain('cannot look up an email address');
  });

  test('what is no login is refused', () => {
    for (const person of ['-ana', 'ana--acme', 'a'.repeat(40), 'ana acme', '12']) {
      const text = `projects: [{ repo: github.com/acme/webshop, people: [${JSON.stringify(person)}] }]\n`;
      if (person === '12') expect(readMachineConfig(write(text)).projects[0]!.people).toEqual(['12']);
      else expect(refusal(text)).toContain('no GitHub login');
    }
    expect(refusal('projects: [{ repo: github.com/acme/webshop, people: [42] }]\n')).toContain('no GitHub login');
  });

  test('a list is per project', () => {
    const { projects } = readMachineConfig(write('projects:\n  - repo: github.com/acme/webshop\n    people: [rui-acme]\n  - repo: github.com/acme/api\n'));
    expect(projects).toEqual([{ repo: 'github.com/acme/webshop', people: ['rui-acme'] }, { repo: 'github.com/acme/api', people: [] }]);
  });
});
