import { describe, expect, test } from 'bun:test';
import { chmodSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { checkConfig, ConfigError, appAt, DEFAULT_BUDGET, DEFAULT_LIMITS, DEFAULT_STATUS, EXAMPLE, readApp, parseConfig, readLimits, readMachineConfig, readRunSettings, placeOf, projectAt, readCodex, readProject, readStatusNames, readTriage } from '../src/config/machine.ts';
import { shownConfig } from '../src/control/settings.ts';
import { tempDir } from './helpers.ts';

const write = (text: string, mode = 0o600) => {
  const path = join(tempDir(), 'config.yaml');
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
};
/** The statuses of a project that names none. */
const STATUS = { started: ['In Progress'], review: ['In Review', 'Review', 'Code Review'] };
/** The triage of a project that names none. */
const TRIAGE = { rules: [], default: 'story' };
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
    expect(checkConfig(Bun.YAML.parse(EXAMPLE))).toMatchObject({ projects: [{ repos: ['github.com/acme/webshop'], people: [{ github: 'rui-acme' }] }] });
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
      projects: [{ repos: ['github.com/acme/webshop'], people: [], status: STATUS, triage: TRIAGE }], jira: {},
      trigger: { label: 'wozka', mode: 'label+assignee' }, labels: { approved: 'approved' }, interval: 30,
      limits: { runs: { hour: 5, day: 20 }, comments: { hour: 10, day: 40 } }, parallel: 5, budget: { fiveHour: 80, weekly: 80, runs: 100 }, codex: undefined, author: undefined, apps: {},
    });
  });

  test('every key', () => {
    const text = 'projects:\n  - repo: github.com/acme/webshop\n    people: [rui-acme, Rui-Acme, ana-acme]\n    status: { started: Doing, review: [Code Review] }\n    triage: { rules: [{ when: { label: bug }, workflow: bugfix }], default: trivial }\ntrigger: { label: factory, mode: label }\nlabels: { approved: ok }\ninterval: 60\nlimits: { runs: { hour: 2, day: 8 }, comments: { hour: 4, day: 30 } }\nparallel: 2\nbudget: { five_hour: 60, weekly: 50, runs: 30 }\ncodex: api-key\nauthor: { name: Ana Lima, email: ana@acme.example }\napps: { acme: { id: 123456, spec_pull_requests: true } }\n';
    expect(readMachineConfig(write(text))).toEqual({
      projects: [{ repos: ['github.com/acme/webshop'], people: [{ github: 'rui-acme' }, { github: 'ana-acme' }], status: { started: ['Doing'], review: ['Code Review'] }, triage: { rules: [{ label: 'bug', workflow: 'bugfix' }], default: 'trivial' } }], jira: {},
      trigger: { label: 'factory', mode: 'label' }, labels: { approved: 'ok' }, interval: 60,
      limits: { runs: { hour: 2, day: 8 }, comments: { hour: 4, day: 30 } }, parallel: 2, budget: { fiveHour: 60, weekly: 50, runs: 30 }, codex: 'api-key', author: { name: 'Ana Lima', email: 'ana@acme.example' }, apps: { acme: { id: 123456, specPullRequests: true } },
    });
  });

  test('the examples in docs/configuration.md pass the check', () => {
    const doc = readFileSync(join(import.meta.dir, '../docs/configuration.md'), 'utf8');
    const examples = [...doc.matchAll(/```yaml\n([\s\S]*?)```/g)].map(([, text]) => text!);
    expect(examples).toHaveLength(2);
    expect(examples[0]).toBe(EXAMPLE);
    for (const text of examples) expect(checkConfig(Bun.YAML.parse(text)).projects.length).toBeGreaterThan(0);
    // The example with every key shows the limits, and they are the defaults.
    expect(Bun.YAML.parse(examples[1]!)).toHaveProperty('limits');
    expect(checkConfig(Bun.YAML.parse(examples[1]!)).limits).toEqual(DEFAULT_LIMITS);
    // And `parallel` with its default, and an author.
    expect(checkConfig(Bun.YAML.parse(examples[1]!))).toMatchObject({ parallel: 5, author: { name: 'Ana Lima', email: 'ana@acme.example' } });
    // And the budget, with its defaults.
    expect(Bun.YAML.parse(examples[1]!)).toHaveProperty('budget', { five_hour: 80, weekly: 80, runs: 100 });
    expect(checkConfig(Bun.YAML.parse(examples[1]!)).budget).toEqual(DEFAULT_BUDGET);
    // Codex is there as a comment only: who copies the example does not switch it on. Without the `#` it is valid.
    expect(checkConfig(Bun.YAML.parse(examples[1]!)).codex).toBeUndefined();
    expect(checkConfig(Bun.YAML.parse(examples[1]!.replace('# codex:', 'codex:'))).codex).toBe('chatgpt');
    // And a project's statuses, which are the defaults.
    expect((Bun.YAML.parse(examples[1]!) as { projects: unknown[] }).projects[0]).toHaveProperty('status');
    expect(checkConfig(Bun.YAML.parse(examples[1]!)).projects[0]!.status).toEqual(STATUS);
    // And a project's triage, with a rule and the default.
    expect(checkConfig(Bun.YAML.parse(examples[1]!)).projects[0]!.triage).toEqual({ rules: [{ label: 'bug', workflow: 'bugfix' }], default: 'story' });
  });
});

describe('a key that is there twice', () => {
  const SHOP = 'projects:\n  - repo: github.com/acme/webshop\n';

  test('at the top, with and without quotes: the key and both lines', () => {
    const path = write(`${SHOP}interval: 30\nparallel: 2\n"interval": 60\n`);
    expect(() => readMachineConfig(path)).toThrow(new ConfigError(`${path}: The key \`interval\` is there twice, in lines 3 and 5. Only the last one counted until now. Keep one of them.`));
  });

  test('escape: a second list of people; control: one list with both', () => {
    const text = `${SHOP}    people: [rui-acme]\n    status: { review: QA }\n    people: [mallory]\n`;
    // Without the check, the second list counts.
    expect(checkConfig(Bun.YAML.parse(text)).projects[0]!.people).toEqual([{ github: 'mallory' }]);
    const message = refusal(text);
    expect(message).toContain('The key `people` is there twice, in lines 3 and 5');
    expect(message).not.toContain('mallory');
    expect(() => readProject(write(text), 'github.com/acme/webshop')).toThrow('`people` is there twice');
    expect(readMachineConfig(write(`${SHOP}    people: [rui-acme, mallory]\n`)).projects[0]!.people).toEqual([{ github: 'rui-acme' }, { github: 'mallory' }]);
  });

  test('escape: a second `limits`, for each reader of the file', () => {
    const path = write(`${SHOP}limits: { runs: { hour: 1, day: 1 } }\nlimits: {}\n`);
    for (const read of [readLimits, readRunSettings]) expect(() => read(path)).toThrow('The key `limits` is there twice, in lines 3 and 4');
  });

  test('the same owner twice in one spelling: neither app posts', () => {
    const path = write(`${SHOP}apps:\n  acme: { id: 1 }\n  acme: { id: 2 }\n`);
    expect(() => readApp(path, 'github.com/acme/webshop')).toThrow('The key `acme` is there twice, in lines 4 and 5');
  });

  test('in one line of JSON', () => {
    expect(refusal('{"projects":[{"repo":"github.com/acme/webshop"}],"limits":{"runs":{"hour":1},"runs":{"hour":5}}}')).toContain('The key `runs` is there twice, both in line 1.');
  });

  test('its value is not shown, and neither is a key that is a private key or a token itself', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\\nmade-up-key\\n-----END RSA PRIVATE KEY-----';
    expect(refusal(`${SHOP}apps:\n  acme: { id: 1, key: "${pem}", key: "${pem}" }\n`)).toMatch(/The key `key` is there twice, both in line 4\. Remove both\. (?!.*made-up-key)/s);
    for (const name of [`"${pem}"`, 'ghs_made-up-key']) {
      const message = refusal(`${SHOP}apps:\n  ${name}: { id: 1 }\n  ${name}: { id: 2 }\n`);
      expect(message).toContain('A key that looks like a private key or a token is there twice, in lines 4 and 5');
      expect(message).not.toContain('made-up-key');
    }
  });

  test('a private key or a token that is there twice: remove both, with the command that stores it; control: another key', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\\nmade-up-key\\n-----END RSA PRIVATE KEY-----';
    for (const twice of ['private_key: made-up-key, private_key: made-up-key', `"${pem}": 1, "${pem}": 2`, 'token: made-up-key, token: made-up-key']) {
      const message = refusal(`${SHOP}apps: { acme: { id: 1, ${twice} } }\n`);
      for (const part of ['is there twice, both in line 3. Remove both.', 'never in this file', 'wozka app-key <id> <file>']) expect(message).toContain(part);
      expect(message).not.toMatch(/made-up-key|Keep one/);
    }
    // The key says nothing of it, and one of its values does.
    const id = refusal(`${SHOP}apps: { acme: { id: "${pem}", id: 1 } }\n`);
    for (const part of ['`id` is there twice', 'never in this file', 'wozka app-key <id> <file>']) expect(id).toContain(part);
    expect(id).not.toContain('made-up-key');
    const jira = refusal(`${SHOP}jira: { acme.atlassian.net: { email: ana@acme.example, token: made-up, token: made-up } }\n`);
    for (const part of ['`token` is there twice', 'Remove both.', 'wozka credential set jira-token']) expect(jira).toContain(part);
    const other = refusal(`${SHOP}apps: { acme: { id: 1, id: 2 } }\n`);
    expect(other).toEndWith('Keep one of them.');
  });

  test('a key without quotes that holds a comma or brackets is accepted; in braces the message says to use quotes', () => {
    const fields = (text: string) => `projects:\n  - repo: github.com/acme/webshop\n    tracker: { jira: acme.atlassian.net, project: SHOP }\n    tickets:\n      required: true\n      type: Task\n      fields:\n        customfield_1:\n${text}jira: { acme.atlassian.net: { email: ana@acme.example } }\n`;
    expect(readMachineConfig(write(fields('          Points (a, b): 1\n'))).projects[0]!.tickets!.fields).toEqual({ customfield_1: { 'Points (a, b)': 1 } });
    expect(refusal(fields('          Points (a, b): 1\n          Points (a, b): 2\n'))).toContain('The key `Points (a, b)` is there twice, in lines 9 and 10');
    expect(refusal(fields('          { 5": 1 }\n'))).toContain('Write each key as `name: value`, with the name in quotes when it holds a comma, a bracket or a quote.');
    expect(readMachineConfig(write(fields('          { "5\\"": 1 }\n'))).projects[0]!.tickets!.fields).toEqual({ customfield_1: { '5"': 1 } });
  });

  test('a name with characters that cannot be seen is shown with their codes', () => {
    expect(refusal('"a\u202eb": 1\n"a\u202eb": 2\n')).toContain('`a\\u{202e}b` is there twice');
  });

  test('the same key in different places is accepted', () => {
    const two = readMachineConfig(write(`${SHOP}    people: [rui-acme]\n  - repo: github.com/acme/api\n    people: [ana-acme]\nlimits:\n  runs: { hour: 2 }\n  comments: { hour: 3 }\n`));
    expect(two.projects.map(({ people }) => people)).toEqual([[{ github: 'rui-acme' }], [{ github: 'ana-acme' }]]);
    expect([two.limits.runs.hour, two.limits.comments.hour]).toEqual([2, 3]);
  });

  test('text that looks like a key is accepted, and the one key counts', () => {
    const text = `# interval: 60\n${SHOP}    status:\n      started: "interval: 60"\n      review: >-\n        interval: 60\n        interval: 60\ninterval: 45 # interval: 60\n`;
    expect(readMachineConfig(write(text))).toMatchObject({ interval: 45, projects: [{ status: { started: ['interval: 60'], review: ['interval: 60 interval: 60'] } }] });
  });

  test('a key that overrides a merged one is accepted, and counts', () => {
    const { projects } = readMachineConfig(write('projects:\n  - &shop\n    repo: github.com/acme/webshop\n    people: [rui-acme]\n  - <<: *shop\n    repo: github.com/acme/api\n'));
    expect(projects.map(({ repos, people }) => [repos, people])).toEqual([[['github.com/acme/webshop'], [{ github: 'rui-acme' }]], [['github.com/acme/api'], [{ github: 'rui-acme' }]]]);
  });

  test('a form in which it cannot be checked is refused, with what to write', () => {
    for (const [form, name] of [['    ? people\n    : [mallory]\n', '`people`'], ['    *name : [mallory]\n', '`*name`']] as const) {
      const message = refusal(`${SHOP}    &name people: [rui-acme]\n${form}`);
      expect(message).toContain(`The key ${name} is written in a form in which the factory cannot tell whether it is there twice. Write each key as \`name: value\`,`);
      expect(message).not.toContain('mallory');
    }
    expect(refusal(`${SHOP}? { a: 1 }\n: 2\n`)).toContain(': A key is written in a form');
  });

  test('every YAML example in the docs passes', () => {
    const docs = join(import.meta.dir, '../docs');
    const examples = [join(docs, '../README.md'), ...readdirSync(docs).filter(name => name.endsWith('.md')).map(name => join(docs, name))].flatMap(path => [...readFileSync(path, 'utf8').matchAll(/^( *)```ya?ml\n([\s\S]*?)^ *```/gm)].map(([, indent, text]) => text!.replaceAll(new RegExp(`^${indent}`, 'gm'), '')));
    expect(examples.length).toBeGreaterThanOrEqual(12);
    for (const text of examples) expect(() => parseConfig(text, 'config.yaml')).not.toThrow();
  });
});

describe('submodules', () => {
  const PLATFORM = 'github.com/acme/platform';
  const API = 'github.com/acme/platform-api';
  const APP = 'github.com/acme/platform-app';
  const projects = (...entries: unknown[]) => JSON.stringify({ projects: entries });

  test('a superproject has its list, and one entry answers for all its repos', () => {
    const config = readMachineConfig(write(projects({ repo: PLATFORM, submodules: [API, APP], people: ['rui-acme'] }, { repo: 'github.com/acme/webshop' })));
    expect(config.projects[0]).toMatchObject({ repos: [PLATFORM], submodules: [API, APP], people: [{ github: 'rui-acme' }] });
    for (const repo of [PLATFORM, API, 'github.com/Acme/Platform-App']) expect(projectAt(config, repo)).toBe(config.projects[0]);
    expect(config.projects[1]).not.toHaveProperty('submodules');
    expect(projectAt(config, 'github.com/acme/secrets')).toBeUndefined();
  });

  test('an empty list means the same as none', () => {
    expect(readMachineConfig(write(projects({ repo: PLATFORM, submodules: [] })))).toEqual(readMachineConfig(write(projects({ repo: PLATFORM }))));
  });

  test('beside a tracker, for the tickets of one repo', () => {
    const config = checkConfig({ jira: { 'acme.atlassian.net': { email: 'ana@acme.example' } }, projects: [{ repo: PLATFORM, submodules: [API], tracker: { jira: 'acme.atlassian.net', project: 'PLAT' } }] });
    expect(projectAt(config, { site: 'acme.atlassian.net', project: 'PLAT' })?.submodules).toEqual([API]);
  });

  test('mistakes are refused, naming the project', () => {
    const beside = refusal(JSON.stringify({ jira: { 'acme.atlassian.net': { email: 'ana@acme.example' } }, projects: [{ repos: [PLATFORM, APP], submodules: [API], tracker: { jira: 'acme.atlassian.net', project: 'PLAT' } }] }));
    expect(beside).toContain(PLATFORM);
    expect(beside).toContain('has both `repos` and `submodules`');
    for (const [entry, why] of [
      [{ repo: PLATFORM, submodules: API }, '`submodules` has to be a list'],
      [{ repo: PLATFORM, submodules: ['gitlab.com/acme/api'] }, 'is not a repo'],
      [{ repo: PLATFORM, submodules: [7] }, 'is not a repo'],
      [{ repo: PLATFORM, submodules: ['github.com/Acme/Platform'] }, "is the project's own `repo`"],
      [{ repo: PLATFORM, submodules: [API, 'github.com/acme/Platform-API'] }, 'twice'],
    ] as const) {
      const message = refusal(projects(entry));
      expect(message).toContain(why);
      expect(message).toContain(`The project ${PLATFORM}`);
    }
  });

  test('a repo with a project of its own is refused, in either order, and the message names both', () => {
    const superproject = { repo: PLATFORM, submodules: [API] };
    for (const other of [{ repo: API }, { repo: 'github.com/acme/other', submodules: ['github.com/acme/PLATFORM-api'] }]) {
      for (const entries of [[superproject, other], [other, superproject]]) {
        const message = refusal(projects(...entries));
        expect(message).toContain(`The project ${entries[1]!.repo}`);
        expect(message).toContain(`the project ${entries[0]!.repo} names too`);
      }
    }
  });

  test('the example in docs/superprojects.md passes the check', () => {
    const doc = readFileSync(join(import.meta.dir, '../docs/superprojects.md'), 'utf8');
    const examples = [...doc.matchAll(/```yaml\n([\s\S]*?)```/g)].map(([, text]) => checkConfig(Bun.YAML.parse(text!)));
    expect(examples).toHaveLength(1);
    expect(examples[0]!.projects[0]!.submodules).toEqual([API, APP]);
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
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ninterval: 86401\n')).toContain('at most 86400');
    expect(checkConfig({ projects: [{ repo: 'github.com/acme/webshop' }], interval: 86_400 }).interval).toBe(86_400);
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ninterval: 12.5\n')).toContain('whole number');
    expect(refusal('projects: [{ repo: github.com/acme/webshop }]\ninterval: "30"\n')).toContain('`interval`');
    expect(refusal('- one\n- two\n')).toContain('map of keys');
    expect(refusal('projects: [\n')).toContain('no YAML');
  });
});

describe('people are named by their GitHub login', () => {
  test('an email address is refused with a message that asks for the login', () => {
    const message = refusal('projects: [{ repo: github.com/acme/webshop, people: [ana@acme.example] }]\n');
    expect(message).toContain('ana@acme.example');
    expect(message).toContain('GitHub login');
    expect(message).toContain('cannot look up an email address');
  });

  test('what is no login is refused', () => {
    for (const person of ['-ana', 'ana--acme', 'a'.repeat(40), 'ana acme', '12']) {
      const text = `projects: [{ repo: github.com/acme/webshop, people: [${JSON.stringify(person)}] }]\n`;
      if (person === '12') expect(readMachineConfig(write(text)).projects[0]!.people).toEqual([{ github: '12' }]);
      else expect(refusal(text)).toContain('no GitHub login');
    }
    expect(refusal('projects: [{ repo: github.com/acme/webshop, people: [42] }]\n')).toContain('no GitHub login');
  });

  test('a list is per project', () => {
    const { projects } = readMachineConfig(write('projects:\n  - repo: github.com/acme/webshop\n    people: [rui-acme]\n  - repo: github.com/acme/api\n'));
    expect(projects).toEqual([{ repos: ['github.com/acme/webshop'], people: [{ github: 'rui-acme' }], status: STATUS, triage: TRIAGE }, { repos: ['github.com/acme/api'], people: [], status: STATUS, triage: TRIAGE }]);
  });
});

describe('limits', () => {
  const repo = 'projects: [{ repo: github.com/acme/webshop }]\n';

  test('one limit, and the other three are the defaults', () => {
    expect(readMachineConfig(write(`${repo}limits: { comments: { hour: 20 } }\n`)).limits).toEqual({ runs: { hour: 5, day: 20 }, comments: { hour: 20, day: 40 } });
  });

  test('a limit of nothing, or of no whole number, is refused with its key', () => {
    expect(refusal(`${repo}limits: { runs: { day: 0 } }\n`)).toContain('`limits.runs.day`');
    expect(refusal(`${repo}limits: { comments: { hour: 2.5 } }\n`)).toContain('`limits.comments.hour`');
    expect(refusal(`${repo}limits: { comments: { hour: "3" } }\n`)).toContain('whole number');
    expect(refusal(`${repo}limits: { runs: 5 }\n`)).toContain('`limits.runs`');
  });

  test('an hour above the day is refused, also against the default day', () => {
    const message = refusal(`${repo}limits: { comments: { hour: 50 } }\n`);
    expect(message).toContain('`limits.comments.hour`');
    expect(message).toContain('40');
    expect(refusal(`${repo}limits: { runs: { hour: 9, day: 8 } }\n`)).toContain('`limits.runs.hour`');
    expect(readMachineConfig(write(`${repo}limits: { runs: { hour: 8, day: 8 } }\n`)).limits.runs).toEqual({ hour: 8, day: 8 });
  });

  test('a key under limits the factory does not know is refused', () => {
    expect(refusal(`${repo}limits: { reviews: { hour: 1 } }\n`)).toContain('`reviews`');
    expect(refusal(`${repo}limits: { runs: { week: 1 } }\n`)).toContain('`week`');
  });

  test('readLimits: the defaults without a file', () => {
    const path = join(tempDir(), 'config.yaml');
    expect(existsSync(path)).toBe(false);
    expect(readLimits(path)).toEqual(DEFAULT_LIMITS);
    // A copy: changing it changes no default.
    readLimits(path).runs.hour = 99;
    expect(DEFAULT_LIMITS.runs.hour).toBe(5);
  });

  test('readLimits reads the file again at each call', () => {
    const path = write(`${repo}limits: { comments: { hour: 3 } }\n`);
    expect(readLimits(path).comments.hour).toBe(3);
    writeFileSync(path, `${repo}limits: { comments: { hour: 12 } }\n`);
    expect(readLimits(path).comments.hour).toBe(12);
  });

  test('readLimits refuses a file with a mistake, with the message wozka watch gives', () => {
    const path = write(`${repo}limits: { comments: { hour: 3 } }\npeple: []\n`);
    let watchSays = '';
    try {
      readMachineConfig(path);
    } catch (error) {
      watchSays = (error as Error).message;
    }
    expect(watchSays).toContain('`peple`');
    expect(() => readLimits(path)).toThrow(watchSays);
  });
});

describe('parallel and author', () => {
  const repo = 'projects: [{ repo: github.com/acme/webshop }]\n';

  test('an author', () => {
    expect(readMachineConfig(write(`${repo}author: { name: Ana Lima, email: ana@acme.example }\n`)).author).toEqual({ name: 'Ana Lima', email: 'ana@acme.example' });
  });

  test('no runs at a time, or no whole number, is refused with its key', () => {
    for (const value of ['0', '-1', '1.5', '"3"', '[2]']) expect(refusal(`${repo}parallel: ${value}\n`)).toContain('`parallel`');
    expect(readMachineConfig(write(`${repo}parallel: 1\n`)).parallel).toBe(1);
  });

  test('an author without an email address, or without a name, is refused with the key', () => {
    expect(refusal(`${repo}author: { name: Ana Lima }\n`)).toContain('`author.email`');
    expect(refusal(`${repo}author: { email: ana@acme.example }\n`)).toContain('`author.name`');
    expect(refusal(`${repo}author: Ana Lima\n`)).toContain('`author`');
  });

  test('an author with another key is refused', () => {
    expect(refusal(`${repo}author: { name: Ana Lima, email: ana@acme.example, signing: true }\n`)).toContain('`signing`');
  });

  test('a name or email with a line break, < or >, or white space at its ends is refused', () => {
    expect(refusal(`${repo}author: { name: "Ana\\nLima", email: ana@acme.example }\n`)).toContain('`author.name`');
    expect(refusal(`${repo}author: { name: Ana Lima, email: "ana@acme.example\\nX-Other: 1" }\n`)).toContain('`author.email`');
    expect(refusal(`${repo}author: { name: "Ana <ana@acme.example>", email: ana@acme.example }\n`)).toContain('`author.name`');
    expect(refusal(`${repo}author: { name: " Ana", email: ana@acme.example }\n`)).toContain('`author.name`');
    expect(refusal(`${repo}author: { name: Ana Lima, email: ana }\n`)).toContain('no email address');
  });

  test('readRunSettings: the defaults without a file, and no author', () => {
    const path = join(tempDir(), 'config.yaml');
    expect(readRunSettings(path)).toEqual({ limits: DEFAULT_LIMITS, parallel: 5, budget: DEFAULT_BUDGET, codex: undefined, author: undefined });
    // A copy: changing it changes no default.
    readRunSettings(path).budget.weekly = 99;
    expect(DEFAULT_BUDGET.weekly).toBe(80);
  });

  test('readRunSettings reads the file again at each call', () => {
    const path = write(`${repo}parallel: 2\n`);
    expect(readRunSettings(path)).toMatchObject({ parallel: 2, author: undefined });
    writeFileSync(path, `${repo}parallel: 3\nauthor: { name: Ana Lima, email: ana@acme.example }\n`);
    expect(readRunSettings(path)).toMatchObject({ parallel: 3, author: { name: 'Ana Lima', email: 'ana@acme.example' } });
  });

  test('readRunSettings refuses a file with a mistake, with the message wozka watch gives', () => {
    const path = write(`${repo}parallel: 0\n`);
    let watchSays = '';
    try {
      readMachineConfig(path);
    } catch (error) {
      watchSays = (error as Error).message;
    }
    expect(watchSays).toContain('`parallel`');
    expect(() => readRunSettings(path)).toThrow(watchSays);
  });
});

// Spec machine-configuration, "Mistakes about the budget are refused" and the scenario "A budget".
describe('the budget', () => {
  const repo = 'projects: [{ repo: github.com/acme/webshop }]\n';

  test('one share: the other two are the defaults', () => {
    expect(readMachineConfig(write(`${repo}budget: { weekly: 50 }\n`)).budget).toEqual({ fiveHour: 80, weekly: 50, runs: 100 });
    // A copy: what one file says changes no default.
    expect(readMachineConfig(write(repo)).budget).toEqual({ fiveHour: 80, weekly: 80, runs: 100 });
  });

  test('a share that is no whole number from 1 to 100 is refused, with its key and what it can be', () => {
    for (const key of ['five_hour', 'weekly']) {
      for (const value of ['0', '-1', '0.8', '80.5', '101', '"80"', '80%', '[80]', 'null', '.nan', '.inf']) {
        const message = refusal(`${repo}budget: { ${key}: ${value} }\n`);
        expect(message).toContain(`\`budget.${key}\``);
        expect(message).toContain('a percentage from 1 to 100');
      }
    }
    // Control: the ends.
    expect(readMachineConfig(write(`${repo}budget: { five_hour: 1, weekly: 100 }\n`)).budget).toEqual({ fiveHour: 1, weekly: 100, runs: 100 });
  });

  test('runs that are no whole number from 1 are refused with the key', () => {
    for (const value of ['0', '-1', '1.5', '"3"', '[2]', 'null', '1e300']) expect(refusal(`${repo}budget: { runs: ${value} }\n`)).toContain('`budget.runs`');
    expect(readMachineConfig(write(`${repo}budget: { runs: 1 }\n`)).budget.runs).toBe(1);
    // It is a number and no share, so it can be above 100.
    expect(readMachineConfig(write(`${repo}budget: { runs: 250 }\n`)).budget.runs).toBe(250);
  });

  test('a key under budget the factory does not know, and a budget that is no map, are refused', () => {
    expect(refusal(`${repo}budget: { daily: 50 }\n`)).toContain('`daily`');
    expect(refusal(`${repo}budget: { fiveHour: 50 }\n`)).toContain('`fiveHour`');
    expect(refusal(`${repo}budget: 80\n`)).toContain('`budget`');
  });

  test('readRunSettings reads it again at each call, and refuses a mistake in it', () => {
    const path = write(`${repo}budget: { weekly: 50 }\n`);
    expect(readRunSettings(path).budget).toEqual({ fiveHour: 80, weekly: 50, runs: 100 });
    writeFileSync(path, `${repo}budget: { weekly: 60, runs: 10 }\n`);
    expect(readRunSettings(path).budget).toEqual({ fiveHour: 80, weekly: 60, runs: 10 });
    writeFileSync(path, `${repo}budget: { weekly: 0 }\n`);
    expect(() => readRunSettings(path)).toThrow('`budget.weekly`');
  });
});

// Spec machine-configuration, "Mistakes about Codex are refused" and the scenarios "Codex" and "A file without Codex".
describe('the sign-in for Codex', () => {
  const repo = 'projects: [{ repo: github.com/acme/webshop }]\n';

  test('either sign-in, and off without the key: there is no default', () => {
    for (const signIn of ['chatgpt', 'api-key'] as const) expect(readMachineConfig(write(`${repo}codex: ${signIn}\n`)).codex).toBe(signIn);
    expect(readMachineConfig(write(repo)).codex).toBeUndefined();
  });

  test('another value is refused, and the message names the key and both values', () => {
    for (const value of ['true', 'false', 'on', 'null', '', '""', '1', 'ChatGPT', 'api_key', 'apikey', '" chatgpt"', '[chatgpt]', '{ sign_in: chatgpt }', 'constructor']) {
      const message = refusal(`${repo}codex: ${value}\n`);
      for (const part of ['`codex`', '`chatgpt`', '`api-key`']) expect(message).toContain(part);
    }
  });

  test('a key of OpenAI in its place is refused without showing it', () => {
    for (const value of ['sk-made-up-key', '{ api-key: sk-made-up-key }']) {
      const message = refusal(`${repo}codex: ${value}\n`);
      expect(message).toContain('never in this file');
      expect(message).not.toContain('made-up');
    }
  });

  test('readRunSettings and readCodex read it again at each call', () => {
    const path = write(`${repo}codex: chatgpt\n`);
    const read = () => [readRunSettings(path).codex, readCodex(path)];
    expect(read()).toEqual(['chatgpt', 'chatgpt']);
    writeFileSync(path, `${repo}codex: api-key\n`);
    expect(read()).toEqual(['api-key', 'api-key']);
    writeFileSync(path, repo);
    expect(read()).toEqual([undefined, undefined]);
  });

  test('readCodex: off without a file, and it throws for a file with a mistake or one that others can change', () => {
    expect(readCodex(join(tempDir(), 'config.yaml'))).toBeUndefined();
    expect(() => readCodex(write(`${repo}codex: true\n`))).toThrow('`codex`');
    expect(() => readCodex(write(`${repo}codex: chatgpt\nparallel: 0\n`))).toThrow('`parallel`');
    expect(() => readCodex(write(`${repo}codex: chatgpt\n`, 0o666))).toThrow('can be changed by other accounts');
  });
});

describe('ticket statuses', () => {
  const project = (status: string) => `projects:\n  - repo: github.com/acme/webshop\n    status: ${status}\n`;
  const statusOf = (status: string) => readMachineConfig(write(project(status))).projects[0]!.status;

  test('the defaults', () => {
    expect(DEFAULT_STATUS).toEqual(STATUS);
    expect(readMachineConfig(write('projects: [{ repo: github.com/acme/webshop }]\n')).projects[0]!.status).toEqual(STATUS);
  });

  test('statuses of a project: one moment named, the other the default', () => {
    expect(statusOf('{ review: Code Review }')).toEqual({ started: ['In Progress'], review: ['Code Review'] });
  });

  test('a list of names keeps its order', () => {
    expect(statusOf('{ started: [Doing, In Progress] }')).toEqual({ started: ['Doing', 'In Progress'], review: STATUS.review });
  });

  test('a moment switched off', () => {
    expect(statusOf('{ started: [] }')).toEqual({ started: [], review: STATUS.review });
  });

  test('a moment the factory does not know is refused with the key and the repo', () => {
    const message = refusal(project('{ done: Done }'));
    expect(message).toContain('`status.done`');
    expect(message).toContain('github.com/acme/webshop');
  });

  test('an empty name, one of 101 characters, one with a line break, or no text is refused with the key and the repo', () => {
    for (const status of ['{ review: [""] }', '{ review: "  " }', `{ started: ${'x'.repeat(101)} }`, '{ started: "In\\nProgress" }', '{ started: 7 }', '{ review: [[Review]] }']) {
      const message = refusal(project(status));
      expect(message).toMatch(/`status\.(started|review)`/);
      expect(message).toContain('github.com/acme/webshop');
    }
    expect(statusOf(`{ started: ${'x'.repeat(100)} }`).started).toEqual(['x'.repeat(100)]);
    expect(refusal(project('Done'))).toContain('`status`');
  });

  test('readStatusNames: the defaults without a file, and for a repo that is no project', () => {
    expect(readStatusNames(join(tempDir(), 'config.yaml'), 'github.com/acme/webshop')).toEqual(STATUS);
    expect(readStatusNames(write(project('{ started: Doing }')), 'github.com/acme/api')).toEqual(STATUS);
  });

  test('readStatusNames finds the project without regard to case', () => {
    expect(readStatusNames(write(project('{ started: Doing }')), 'github.com/Acme/WebShop').started).toEqual(['Doing']);
  });

  test('readStatusNames reads the file again at each call', () => {
    const path = write(project('{ review: In Review }'));
    expect(readStatusNames(path, 'github.com/acme/webshop').review).toEqual(['In Review']);
    writeFileSync(path, project('{ review: Code Review }'));
    expect(readStatusNames(path, 'github.com/acme/webshop').review).toEqual(['Code Review']);
  });

  test('readStatusNames refuses a file with a mistake, with the message wozka watch gives', () => {
    const path = write(project('{ started: 7 }'));
    expect(() => readStatusNames(path, 'github.com/acme/webshop')).toThrow('`status.started`');
  });
});

describe('triage settings', () => {
  const project = (triage: string) => `projects:\n  - repo: github.com/acme/webshop\n    triage: ${triage}\n`;
  const triageOf = (triage: string) => readMachineConfig(write(project(triage))).projects[0]!.triage;

  test('triage rules of a project: a rule on a label, and a default', () => {
    expect(triageOf('{ rules: [{ when: { label: bug }, workflow: bugfix }], default: trivial }')).toEqual({ rules: [{ label: 'bug', workflow: 'bugfix' }], default: 'trivial' });
  });

  test('without `triage`, or with only rules: no rules, and the default `story`', () => {
    expect(readMachineConfig(write('projects: [{ repo: github.com/acme/webshop }]\n')).projects[0]!.triage).toEqual(TRIAGE);
    expect(triageOf('{ rules: [{ when: { label: docs }, workflow: trivial }] }').default).toBe('story');
  });

  test('rules keep their order', () => {
    expect(triageOf('{ rules: [{ when: { label: bug }, workflow: bugfix }, { when: { label: ui }, workflow: story }] }').rules.map(rule => rule.label)).toEqual(['bug', 'ui']);
  });

  test('a rule on a Jira issue type without a tracker is refused with the key, the repo and the missing tracker', () => {
    const message = refusal(project('{ rules: [{ when: { jira_type: Bug }, workflow: bugfix }] }'));
    expect(message).toContain('`triage.rules[0].when.jira_type`');
    expect(message).toContain('github.com/acme/webshop');
    expect(message).toContain('no `tracker`');
  });

  test('a property no rule knows is refused with the key and the repo', () => {
    const message = refusal(project('{ rules: [{ when: { priority: High }, workflow: bugfix }] }'));
    expect(message).toContain('`triage.rules[0].when.priority`');
    expect(message).toContain('github.com/acme/webshop');
  });

  test('a workflow name with a path, or that is no name, is refused with the key and the repo', () => {
    for (const [triage, key] of [['{ default: ../story }', '`triage.default`'], ['{ default: story/x }', '`triage.default`'], ['{ default: 7 }', '`triage.default`'], ['{ rules: [{ when: { label: bug }, workflow: ../bugfix }] }', '`triage.rules[0].workflow`'], ['{ rules: [{ when: { label: bug } }] }', '`triage.rules[0].workflow`']]) {
      const message = refusal(project(triage!));
      expect(message).toContain(key!);
      expect(message).toContain('github.com/acme/webshop');
    }
  });

  test('a rule without exactly one `when` is refused', () => {
    for (const [triage, key] of [['{ rules: [{ workflow: bugfix }] }', 'triage.rules[0].when'], ['{ rules: [{ when: {}, workflow: bugfix }] }', 'triage.rules[0].when'], ['{ rules: [{ when: { label: bug, component: ui }, workflow: bugfix }] }', 'triage.rules[0].when.component'], ['{ rules: [{ when: { label: "" }, workflow: bugfix }] }', 'triage.rules[0].when.label'], ['{ rules: bug }', 'triage.rules'], ['{ rule: [] }', 'rule'], ['{ rules: [{ when: { label: bug }, workflow: bugfix, why: x }] }', 'why']]) {
      const message = refusal(project(triage!));
      expect(message).toContain(key!);
      expect(message).toContain('github.com/acme/webshop');
    }
  });

  test('readTriage reads the file again at each call: a change counts from the next triage', () => {
    const path = write(project('{ default: story }'));
    expect(readTriage(path, 'github.com/acme/webshop').rules).toEqual([]);
    writeFileSync(path, project('{ rules: [{ when: { label: bug }, workflow: bugfix }] }'));
    expect(readTriage(path, 'github.com/Acme/WebShop').rules).toEqual([{ label: 'bug', workflow: 'bugfix' }]);
  });

  test('readTriage: the defaults without a file, and for a repo that is no project', () => {
    expect(readTriage(join(tempDir(), 'config.yaml'), 'github.com/acme/webshop')).toEqual(TRIAGE);
    expect(readTriage(write(project('{ default: trivial }')), 'github.com/acme/api')).toEqual(TRIAGE);
  });
});

describe('a Jira project', () => {
  const JIRA = 'jira: { acme.atlassian.net: { email: ana@acme.example } }\n';
  const TRACKER = 'tracker: { jira: acme.atlassian.net, project: PLAT }';
  /** A file with one project of one repo and a tracker, and these keys. */
  const jira = (more = '') => `${JIRA}projects:\n  - repo: github.com/acme/platform\n    ${TRACKER}\n${more === '' ? '' : `    ${more}\n`}`;
  /** The same with two repos. */
  const several = (more = '') => jira(more).replace('repo: github.com/acme/platform', 'repos: [github.com/acme/api, github.com/acme/app]');
  const first = (text: string) => readMachineConfig(write(text)).projects[0]!;
  /** Refused, with each of these in the message. */
  const refused = (text: string, ...holds: string[]) => {
    const message = refusal(text);
    for (const part of holds) expect(message).toContain(part);
    return message;
  };

  test('a repo with a tracker: the defaults, and the account of the site', () => {
    const config = readMachineConfig(write(jira()));
    expect(config.jira).toEqual({ 'acme.atlassian.net': { email: 'ana@acme.example' } });
    // Compared strictly: a key that is not in the file is not in the result either.
    expect(config.projects).toStrictEqual([{ repos: ['github.com/acme/platform'], people: [], tracker: { site: 'acme.atlassian.net', project: 'PLAT' }, status: STATUS, triage: TRIAGE }]);
  });

  test('several repos with a tracker', () => {
    expect(first(several()).repos).toEqual(['github.com/acme/api', 'github.com/acme/app']);
    // One in the list is as good as `repo`.
    expect(first(several().replace(', github.com/acme/app', '')).repos).toEqual(['github.com/acme/api']);
  });

  test('a file of an earlier version has none of the keys for Jira in its projects', () => {
    const config = readMachineConfig(write('projects:\n  - repo: github.com/acme/webshop\n    people: [rui-acme]\n    triage: { rules: [{ when: { label: bug }, workflow: bugfix }] }\n'));
    expect(config.jira).toStrictEqual({});
    expect(config.projects).toStrictEqual([{ repos: ['github.com/acme/webshop'], people: [{ github: 'rui-acme' }], status: STATUS, triage: { rules: [{ label: 'bug', workflow: 'bugfix' }], default: 'story' } }]);
    // A trigger label with a space was fine, and is.
    expect(readMachineConfig(write('projects: [{ repo: github.com/acme/webshop }]\ntrigger: { label: start work }\n')).trigger.label).toBe('start work');
  });

  test('a site is kept and compared in lower case', () => {
    const text = jira().replace('jira: { acme.atlassian.net', 'jira: { Acme.Atlassian.NET').replace('jira: acme', 'jira: ACME');
    expect(readMachineConfig(write(text))).toMatchObject({ jira: { 'acme.atlassian.net': { email: 'ana@acme.example' } }, projects: [{ tracker: { site: 'acme.atlassian.net' } }] });
    refused(text.replace('ana@acme.example }', 'ana@acme.example }, acme.atlassian.net: { email: rui@acme.example }'), '`jira.acme.atlassian.net`', 'twice');
  });

  test('escape: a site with another address is refused, under `jira` and in a tracker', () => {
    for (const site of ['acme.atlassian.net.attacker.example', 'attacker.example', 'attacker.example/acme.atlassian.net', 'acme.atlassian.net@attacker.example', 'https://acme.atlassian.net', 'acme.atlassian.net:8443', 'acme.atlassian.net/', 'a.b.atlassian.net', '.atlassian.net', 'atlassian.net', 'acme.atlassian.net.', 'acme-atlassian.net', ' acme.atlassian.net', 'acme.atlassian.net\n', 'acme.atlassian.net\nattacker.example', 'аcme.atlassian.net']) {
      const quoted = JSON.stringify(site);
      refused(jira().replace('jira: { acme.atlassian.net:', `jira: { ${quoted}:`), '`jira`', 'no site of Jira Cloud');
      refused(jira().replace('{ jira: acme.atlassian.net,', `{ jira: ${quoted},`), '`tracker.jira`', 'github.com/acme/platform', 'no site of Jira Cloud');
    }
    // Control: the site itself is accepted, written the same way.
    expect(first(jira().replaceAll('acme.atlassian.net', '"acme.atlassian.net"')).tracker).toEqual({ site: 'acme.atlassian.net', project: 'PLAT' });
  });

  test('a token in the file is refused with the command that stores it, and is not repeated', () => {
    const message = refused(jira().replace('ana@acme.example }', 'ana@acme.example, token: made-up-token }'), '`jira.acme.atlassian.net`', '`token`', 'wozka credential set jira-token acme.atlassian.net');
    expect(message).not.toContain('made-up-token');
    // Nor one that stands where the address belongs.
    expect(refused(jira().replace('email: ana@acme.example', 'email: made-up-token'), '`jira.acme.atlassian.net.email`')).not.toContain('made-up-token');
  });

  test('a site needs an email address, and nothing else', () => {
    refused(jira().replace('{ email: ana@acme.example }', '{}'), '`jira.acme.atlassian.net`', '`email`');
    refused(jira().replace('ana@acme.example }', 'ana@acme.example, cloud: x }'), '`jira.acme.atlassian.net`', '`cloud`');
    refused(`jira: []\nprojects: [{ repo: github.com/acme/webshop }]\n`, '`jira`');
  });

  test('a site without an account is refused with the site and the key `jira`', () => {
    refused(jira().replace(JIRA, ''), 'github.com/acme/platform', '`acme.atlassian.net`', '`jira`');
    refused(jira().replace('jira: { acme.', 'jira: { shop.'), '`acme.atlassian.net`', '`jira`');
  });

  test('a project key that Jira would not allow is refused', () => {
    for (const key of ['plat', 'P', '7PLAT', 'PLAT-7', '"PLAT OR 1=1"', '7', '"PLAT\\" OR"']) refused(jira().replace('project: PLAT', `project: ${key}`), '`tracker.project`', 'github.com/acme/platform');
    refused(jira().replace(', project: PLAT', ''), '`tracker.project`');
    refused(jira().replace('project: PLAT', 'project: PLAT, board: 1'), '`board`', 'github.com/acme/platform');
    expect(first(jira().replace('project: PLAT', 'project: WEB_2')).tracker!.project).toBe('WEB_2');
  });

  test('a Jira project of two entries is refused, and the same key on another site is not', () => {
    const second = `  - repo: github.com/acme/app\n    ${TRACKER}\n`;
    refused(jira() + second, 'github.com/acme/app', '`tracker.project`', '`PLAT`');
    const two = jira().replace(' } }\n', ' }, shop.atlassian.net: { email: ana@acme.example } }\n') + second.replace('acme.atlassian.net', 'shop.atlassian.net');
    expect(readMachineConfig(write(two)).projects.map(({ tracker }) => tracker!.site)).toEqual(['acme.atlassian.net', 'shop.atlassian.net']);
  });

  test('a list without a tracker is refused: an issue on GitHub belongs to its own repo', () => {
    refused('projects: [{ repos: [github.com/acme/api, github.com/acme/app] }]\n', '`repos`', '`tracker`', 'github.com/acme/api', 'its own repo');
  });

  test('`repo` and `repos` together, neither, an empty list, and a repo in two entries are refused', () => {
    refused(jira('repos: [github.com/acme/app]'), '`repo`', '`repos`', 'github.com/acme/platform');
    refused(jira().replace('repo: github.com/acme/platform', 'people: []'), '`repo`', 'PLAT');
    refused(several().replace('[github.com/acme/api, github.com/acme/app]', '[]'), '`repos`', 'PLAT');
    refused(several().replace('github.com/acme/app', 'gitlab.com/acme/app'), 'is not a repo', 'github.com/acme/api');
    refused(several().replace('github.com/acme/app', '7'), '`repos`', 'github.com/acme/api');
    refused(several().replace('github.com/acme/app', 'github.com/Acme/API'), 'github.com/Acme/API', 'twice');
    refused(`${several()}  - repo: github.com/Acme/App\n`, 'github.com/Acme/App', 'twice');
    refused(`${JIRA}projects:\n  - repo: github.com/acme/app\n${several().split('projects:\n')[1]}`, 'github.com/acme/api', 'github.com/acme/app', 'twice');
  });

  test('a trigger label with a space is refused when a project has a tracker', () => {
    refused(`${jira()}trigger: { label: start work }\n`, '`trigger.label`', '`start work`', 'no spaces', 'github.com/acme/platform');
    expect(readMachineConfig(write(`${jira()}trigger: { label: start-work }\n`)).trigger.label).toBe('start-work');
  });

  test('a person in both systems, by address or by account id', () => {
    expect(first(jira('people: [{ github: rui-acme, email: rui@acme.example }, { github: bob-acme, jira: "712020:0a1b-2c3d" }, ana-acme, { github: eve-acme }]')).people).toStrictEqual([
      { github: 'rui-acme', email: 'rui@acme.example' }, { github: 'bob-acme', jira: '712020:0a1b-2c3d' }, { github: 'ana-acme' }, { github: 'eve-acme' },
    ]);
  });

  test('a person who is not clear is refused', () => {
    refused(jira('people: [{ email: rui@acme.example }]'), '`people[0]`', '`github`', 'cannot look up an email address', 'github.com/acme/platform');
    refused(jira('people: [rui@acme.example]'), 'cannot look up an email address', 'GitHub login');
    refused(jira('people: [{ github: rui@acme.example }]'), 'cannot look up an email address');
    refused(jira('people: [{ github: rui-acme, email: rui@acme.example, jira: 5b10a2844c20165700ede21g }]'), '`people[0]`', '`email`', '`jira`');
    refused(jira('people: [{ github: rui-acme, email: rui }]'), '`people[0].email`');
    refused(jira('people: [{ github: rui-acme, jira: "5b10 OR" }]'), '`people[0].jira`');
    refused(jira('people: [{ github: rui-acme, jira: 7 }]'), '`people[0].jira`', 'quotes');
    refused(jira('people: [{ github: rui-acme, name: Rui }]'), '`people[0]`', '`name`');
    // Twice, with two answers to who it is in Jira. The same twice is one person, as before.
    refused(jira('people: [rui-acme, { github: Rui-Acme, email: rui@acme.example }]'), '`Rui-Acme`', 'twice');
    expect(first(jira('people: [{ github: rui-acme, email: rui@acme.example }, { github: rui-acme, email: rui@acme.example }]')).people).toHaveLength(1);
  });

  test('who a person is in Jira is refused in a project without a tracker', () => {
    for (const [key, value] of [['email', 'rui@acme.example'], ['jira', '5b10a2844c20165700ede21g']]) {
      refused(`projects: [{ repo: github.com/acme/webshop, people: [{ github: rui-acme, ${key}: "${value}" }] }]\n`, `\`people[0].${key}\``, '`tracker`', 'github.com/acme/webshop');
    }
    expect(first('projects: [{ repo: github.com/acme/webshop, people: [{ github: rui-acme }] }]\n').people).toEqual([{ github: 'rui-acme' }]);
  });

  test('who can inform: roles, nobody else, or not named', () => {
    expect(first(jira('inform: [Analysts, Service Desk Team]')).inform).toEqual(['Analysts', 'Service Desk Team']);
    expect(first(jira('inform: []')).inform).toEqual([]);
    expect(first(jira())).not.toHaveProperty('inform');
    for (const value of ['Analysts', '[""]', '[7]', '[" Analysts"]', '["Ana\\nlysts"]', '{}']) refused(jira(`inform: ${value}`), '`inform`', 'github.com/acme/platform');
    refused('projects: [{ repo: github.com/acme/webshop, inform: [Analysts] }]\n', '`inform`', '`tracker`', 'github.com/acme/webshop');
  });

  test('required tickets', () => {
    expect(first(jira('tickets: { required: true, type: Task, components: [Shop] }')).tickets).toStrictEqual({ required: true, type: 'Task', components: ['Shop'], fields: {} });
    expect(first(jira('tickets: { required: false }')).tickets).toStrictEqual({ required: false, components: [], fields: {} });
    // Values are kept as Jira takes them.
    expect(first(jira('tickets: { required: true, type: Task, fields: { customfield_10011: { value: High }, priority: { id: "3" }, duedate: null, customfield_10012: [1, 2.5] } }')).tickets!.fields).toStrictEqual({ customfield_10011: { value: 'High' }, priority: { id: '3' }, duedate: null, customfield_10012: [1, 2.5] });
  });

  test('labels by the back door, and the other fields the factory sets itself, are refused', () => {
    for (const id of ['labels', 'project', 'type', 'issuetype', 'summary', 'description', 'assignee', 'Labels', 'issueType']) {
      refused(jira(`tickets: { required: true, type: Task, fields: { ${id}: [wozka] } }`), `\`tickets.fields.${id}\``, 'github.com/acme/platform');
    }
    refused(jira('tickets: { required: true, type: Task, fields: { " labels": [wozka] } }'), 'tickets.fields. labels');
    refused(jira('tickets: { required: true, type: Task, fields: { Story Points: 3 } }'), '`tickets.fields.Story Points`', 'no id of a field');
    refused(jira('tickets: { required: true, type: Task, components: [Shop], fields: { components: [{ name: App }] } }'), '`tickets.fields.components`', '`tickets.components`');
  });

  test('`tickets` with a mistake is refused', () => {
    refused(jira('tickets: { required: true }'), '`tickets.type`', 'github.com/acme/platform');
    refused(jira('tickets: { type: Task }'), '`tickets.required`');
    refused(jira('tickets: { required: "yes", type: Task }'), '`tickets.required`');
    refused(jira('tickets: { required: true, type: "" }'), '`tickets.type`');
    refused(jira('tickets: { required: true, type: Task, components: Shop }'), '`tickets.components`');
    refused(jira('tickets: { required: true, type: Task, components: [7] }'), '`tickets.components`');
    refused(jira('tickets: { required: true, type: Task, fields: [labels] }'), '`tickets.fields`');
    refused(jira('tickets: { required: true, type: Task, labels: [wozka] }'), '`labels`');
    refused('projects: [{ repo: github.com/acme/webshop, tickets: { required: false } }]\n', '`tickets`', '`tracker`', 'github.com/acme/webshop');
  });

  test('rules on issue types, components and repos', () => {
    expect(first(several('triage: { rules: [{ when: { jira_type: Bug }, workflow: bugfix }, { when: { component: Shop API }, repo: github.com/Acme/API }, { when: { label: ui }, repo: github.com/acme/app, workflow: trivial }] }')).triage.rules).toStrictEqual([
      { jiraType: 'Bug', workflow: 'bugfix' }, { component: 'Shop API', repo: 'github.com/acme/api' }, { label: 'ui', workflow: 'trivial', repo: 'github.com/acme/app' },
    ]);
  });

  test('a rule with two properties, or that chooses nothing, or a repo of another project, is refused', () => {
    refused(several('triage: { rules: [{ when: { jira_type: Bug, component: Shop }, workflow: bugfix }] }'), '`triage.rules[0].when`', '`jira_type`', '`component`', 'github.com/acme/api');
    refused(several('triage: { rules: [{ when: { label: bug, jira_type: Bug }, workflow: bugfix }] }'), '`triage.rules[0].when`');
    refused(several('triage: { rules: [{ when: { jira_type: "" }, workflow: bugfix }] }'), '`triage.rules[0].when.jira_type`');
    refused(several('triage: { rules: [{ when: { component: 7 }, workflow: bugfix }] }'), '`triage.rules[0].when.component`');
    refused(several('triage: { rules: [{ when: { label: ~ }, workflow: bugfix }] }'), '`triage.rules[0].when.label`');
    refused(several('triage: { rules: [{ when: { component: Shop } }] }'), '`triage.rules[0].workflow`', '`triage.rules[0].repo`');
    refused(several('triage: { rules: [{ when: { component: Shop }, repo: github.com/acme/webshop }] }'), '`triage.rules[0].repo`', '`github.com/acme/webshop`', '`github.com/acme/app`');
    refused(several('triage: { rules: [{ when: { component: Shop }, repo: 7 }] }'), '`triage.rules[0].repo`');
  });

  test('a rule on a component, or for a repo, is refused in a project without a tracker', () => {
    const project = (rule: string) => `projects:\n  - repo: github.com/acme/webshop\n    triage: { rules: [${rule}] }\n`;
    refused(project('{ when: { component: Shop }, workflow: bugfix }'), '`triage.rules[0].when.component`', 'no `tracker`', 'github.com/acme/webshop');
    refused(project('{ when: { label: bug }, repo: github.com/acme/webshop }'), '`triage.rules[0].repo`', 'no `tracker`', 'github.com/acme/webshop');
  });

  test('the place of a ticket, and the project it belongs to', () => {
    expect(placeOf({ tracker: 'github.com/acme/app', key: '12' })).toBe('github.com/acme/app');
    expect(placeOf({ tracker: 'acme.atlassian.net', key: 'WEB_2-7' })).toEqual({ site: 'acme.atlassian.net', project: 'WEB_2' });
    const config = readMachineConfig(write(`${several()}  - repo: github.com/acme/webshop\n`));
    const [shop, webshop] = config.projects;
    expect(projectAt(config, 'github.com/Acme/App')).toBe(shop!);
    expect(projectAt(config, placeOf({ tracker: 'ACME.atlassian.net', key: 'PLAT-7' }))).toBe(shop!);
    expect(projectAt(config, 'github.com/acme/webshop')).toBe(webshop!);
    for (const ticket of [{ tracker: 'acme.atlassian.net', key: 'PLATFORM-7' }, { tracker: 'shop.atlassian.net', key: 'PLAT-7' }, { tracker: 'acme.atlassian.net', key: 'PLAT' }, { tracker: 'github.com/acme/other', key: '12' }]) {
      expect(projectAt(config, placeOf(ticket))).toBeUndefined();
    }
  });

  test('the settings of a project are found by its Jira project too, read again at each call', () => {
    const path = write(several('status: { started: Doing }'));
    const place = { site: 'acme.atlassian.net', project: 'PLAT' };
    expect(readStatusNames(path, place).started).toEqual(['Doing']);
    expect(readProject(path, place)!.repos).toEqual(['github.com/acme/api', 'github.com/acme/app']);
    writeFileSync(path, several('triage: { default: trivial }'));
    expect(readStatusNames(path, place)).toEqual(STATUS);
    expect(readTriage(path, place).default).toBe('trivial');
    expect(readTriage(path, 'github.com/acme/app').default).toBe('trivial');
    expect(readTriage(path, { ...place, project: 'SHOP' })).toEqual(TRIAGE);
    expect(readProject(path, { ...place, project: 'SHOP' })).toBeUndefined();
    expect(readProject(join(tempDir(), 'config.yaml'), place)).toBeUndefined();
  });
});

describe('what CI may give to code that nobody read', () => {
  const PROJECT = 'projects:\n  - repo: github.com/acme/webshop\n';
  const KEYS = [['ci_secrets', 'ciSecrets'], ['ci_rights', 'ciRights'], ['ci_runners', 'ciRunners']] as const;
  const shown = (text: string) => Object.fromEntries(shownConfig(write(text)).projects[0]!.settings.filter(({ key }) => key.startsWith('ci_')).map(({ key, value, default: isDefault }) => [key, [value, isDefault]]));

  test('each kind is accepted by its own key, and without one the file means what it meant', () => {
    const [plain] = readMachineConfig(write(PROJECT)).projects;
    for (const [, field] of KEYS) expect(plain).not.toHaveProperty(field);
    for (const [key, field] of KEYS) {
      const [project] = readMachineConfig(write(`${PROJECT}    ${key}: accepted\n`)).projects;
      expect(project).toEqual({ ...plain!, [field]: 'accepted' });
    }
  });

  test('all three are shown, also those that are not set', () => {
    expect(shown(`${PROJECT}    ci_runners: accepted\n`)).toEqual({ ci_secrets: [null, true], ci_rights: [null, true], ci_runners: ['accepted', false] });
  });

  test('another value, and a key outside a project, are refused with the key', () => {
    for (const [key] of KEYS) {
      for (const value of ['self-hosted', 'true', 'Accepted', '[accepted]', '']) expect(refusal(`${PROJECT}    ${key}: ${value}\n`)).toContain(`The project github.com/acme/webshop: \`${key}\` can only be \`accepted\`. Write that, or remove the key`);
      expect(refusal(`${PROJECT}${key}: accepted\n`)).toContain(`has the key \`${key}\``);
    }
  });
});

describe('the apps that post', () => {
  const REPOS = 'projects: [{ repo: github.com/acme/webshop }]\n';
  const refused = (apps: string, ...holds: string[]) => {
    const message = refusal(`${REPOS}apps: ${apps}\n`);
    for (const part of holds) expect(message).toContain(part);
    return message;
  };

  test('an app posts in every repo of its owner, in any case, and opens no spec pull request unless asked', () => {
    const config = readMachineConfig(write(`${REPOS}apps: { Acme: { id: 123456 }, ana-l: { id: 7, spec_pull_requests: true } }\n`));
    expect(config.apps).toEqual({ acme: { id: 123456, specPullRequests: false }, 'ana-l': { id: 7, specPullRequests: true } });
    for (const repo of ['github.com/acme/webshop', 'github.com/ACME/other']) expect(appAt(config, repo)).toEqual({ id: 123456, specPullRequests: false });
    for (const repo of ['github.com/acme-2/webshop', 'github.com/bob/acme', 'github.com/constructor/x']) expect(appAt(config, repo)).toBeUndefined();
  });

  test('a file without one means what it meant before', () => {
    expect(readMachineConfig(write(REPOS)).apps).toEqual({});
    expect(readMachineConfig(write(`${REPOS}apps: {}\n`)).apps).toEqual({});
    expect(readApp(join(tempDir(), 'config.yaml'), 'github.com/acme/webshop')).toBeUndefined();
  });

  test('read again at each use: an app that is taken out no longer posts', () => {
    const path = write(`${REPOS}apps: { acme: { id: 123456 } }\n`);
    expect(readApp(path, 'github.com/acme/webshop')?.id).toBe(123456);
    writeFileSync(path, REPOS);
    expect(readApp(path, 'github.com/acme/webshop')).toBeUndefined();
  });

  test('mistakes are refused with the key', () => {
    refused('{ acme: {} }', '`apps.acme.id`');
    for (const id of ['0', '-1', '1.5', '"123456"', '~', '[1]', '1e30']) refused(`{ acme: { id: ${id} } }`, '`apps.acme.id`', 'whole number');
    refused('{ acme/webshop: { id: 123456 } }', '`apps`', '`acme/webshop`', 'an owner is expected');
    for (const name of ['github.com', '"acme-wozka[bot]"', '-acme', '"a b"']) refused(`{ ${name}: { id: 1 } }`, 'an owner is expected');
    refused('{ acme: { id: 1 }, Acme: { id: 2 } }', '`apps.Acme`', 'twice');
    for (const value of ['yes please', '1', '~', '"true"']) refused(`{ acme: { id: 1, spec_pull_requests: ${value} } }`, '`apps.acme.spec_pull_requests`', '`true` or `false`');
    refused('{ acme: { id: 1, slug: x } }', '`apps.acme`', '`slug`');
    for (const value of ['[]', '7', '~']) refused(value, '`apps`');
    refused('{ acme: 123456 }', '`apps.acme`');
  });

  test('a private key or a token is refused without showing it, with the command that stores a key', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\\nmade-up-key\\n-----END RSA PRIVATE KEY-----';
    for (const entry of [`{ id: 123456, key: "${pem}" }`, `{ id: 123456, private_key: "made-up-key" }`, `{ id: 123456, slug: "ghs_made-up-key" }`, `{ token: github_pat_made-up-key }`, `{ id: "${pem}" }`, `"${pem}"`, `{ id: 123456, pem: { a: made-up-key } }`]) {
      const message = refused(`{ acme: ${entry} }`, '`apps.acme`', 'wozka app-key');
      expect(message).not.toContain('made-up-key');
      if (entry.includes('id: 123456')) expect(message).toContain('wozka app-key 123456 <file>');
    }
    for (const whole of [`"${pem}"`, `{ "${pem}": { id: 1 } }`]) expect(refused(whole, 'wozka app-key')).not.toContain('made-up-key');
  });
});
