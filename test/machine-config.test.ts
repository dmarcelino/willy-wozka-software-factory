import { describe, expect, test } from 'bun:test';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { checkConfig, ConfigError, DEFAULT_LIMITS, DEFAULT_STATUS, EXAMPLE, readLimits, readMachineConfig, readRunSettings, readStatusNames, readTriage } from '../src/config/machine.ts';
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
      projects: [{ repo: 'github.com/acme/webshop', people: [], status: STATUS, triage: TRIAGE }],
      trigger: { label: 'wozka', mode: 'label+assignee' }, labels: { approved: 'approved' }, interval: 30,
      limits: { runs: { hour: 5, day: 20 }, comments: { hour: 10, day: 40 } }, parallel: 5, author: undefined,
    });
  });

  test('every key', () => {
    const text = 'projects:\n  - repo: github.com/acme/webshop\n    people: [rui-acme, Rui-Acme, ana-acme]\n    status: { started: Doing, review: [Code Review] }\n    triage: { rules: [{ when: { label: bug }, workflow: bugfix }], default: trivial }\ntrigger: { label: factory, mode: label }\nlabels: { approved: ok }\ninterval: 60\nlimits: { runs: { hour: 2, day: 8 }, comments: { hour: 4, day: 30 } }\nparallel: 2\nauthor: { name: Ana Lima, email: ana@acme.example }\n';
    expect(readMachineConfig(write(text))).toEqual({
      projects: [{ repo: 'github.com/acme/webshop', people: ['rui-acme', 'ana-acme'], status: { started: ['Doing'], review: ['Code Review'] }, triage: { rules: [{ label: 'bug', workflow: 'bugfix' }], default: 'trivial' } }],
      trigger: { label: 'factory', mode: 'label' }, labels: { approved: 'ok' }, interval: 60,
      limits: { runs: { hour: 2, day: 8 }, comments: { hour: 4, day: 30 } }, parallel: 2, author: { name: 'Ana Lima', email: 'ana@acme.example' },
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
    // And a project's statuses, which are the defaults.
    expect((Bun.YAML.parse(examples[1]!) as { projects: unknown[] }).projects[0]).toHaveProperty('status');
    expect(checkConfig(Bun.YAML.parse(examples[1]!)).projects[0]!.status).toEqual(STATUS);
    // And a project's triage, with a rule and the default.
    expect(checkConfig(Bun.YAML.parse(examples[1]!)).projects[0]!.triage).toEqual({ rules: [{ label: 'bug', workflow: 'bugfix' }], default: 'story' });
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
    expect(projects).toEqual([{ repo: 'github.com/acme/webshop', people: ['rui-acme'], status: STATUS, triage: TRIAGE }, { repo: 'github.com/acme/api', people: [], status: STATUS, triage: TRIAGE }]);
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
    expect(readRunSettings(path)).toEqual({ limits: DEFAULT_LIMITS, parallel: 5, author: undefined });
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

  test('a rule on a Jira issue type is refused with the key and the repo', () => {
    const message = refusal(project('{ rules: [{ when: { jira_type: Bug }, workflow: bugfix }] }'));
    expect(message).toContain('`triage.rules[0].when.jira_type`');
    expect(message).toContain('github.com/acme/webshop');
  });

  test('a workflow name with a path, or that is no name, is refused with the key and the repo', () => {
    for (const [triage, key] of [['{ default: ../story }', '`triage.default`'], ['{ default: story/x }', '`triage.default`'], ['{ default: 7 }', '`triage.default`'], ['{ rules: [{ when: { label: bug }, workflow: ../bugfix }] }', '`triage.rules[0].workflow`'], ['{ rules: [{ when: { label: bug } }] }', '`triage.rules[0].workflow`']]) {
      const message = refusal(project(triage!));
      expect(message).toContain(key!);
      expect(message).toContain('github.com/acme/webshop');
    }
  });

  test('a rule without exactly one `when` of the kind `label` is refused', () => {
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
