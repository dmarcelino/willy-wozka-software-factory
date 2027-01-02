import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lineDifference } from '../src/config/edit.ts';
import { isSecurity, settingNamed, SETTINGS } from '../src/config/keys.ts';
import { checkConfig, readMachineConfig } from '../src/config/machine.ts';
import { applyPlan, type ConfigChange, lookUpPeople, planChange, type WriteStep } from '../src/control/config-change.ts';
import { changesIn, noteOutsideChange, sha256 } from '../src/control/config-log.ts';
import { shownConfig } from '../src/control/settings.ts';
import { askConfig, listRequests } from '../src/control/requests.ts';
import { mcpSource, TERMINAL } from '../src/control/source.ts';
import { layoutOf } from '../src/layout.ts';
import { tryLock } from '../src/lock.ts';
import { tempDir } from './helpers.ts';
import { standInGitHub, TOKEN } from './stand-in-github.ts';
import { JIRA_TOKEN, standInJira } from './stand-in-jira.ts';
import { inTerminal } from './terminal.ts';

setDefaultTimeout(60_000);

const MAIN = join(import.meta.dir, 'config-main.ts');
const SHOP = 'github.com/acme/webshop';
const BASE = `# My factory
projects:
  # the shop
  - repo: ${SHOP}
    people: [rui-acme]   # who else

# keep these low
limits:
  runs: { hour: 5, day: 20 }   # per ticket
interval: 30 # seconds
`;

const gitHub = await standInGitHub();
const jira = await standInJira();
for (const login of ['rui-acme', 'ana-acme']) gitHub.person(login);
afterAll(() => {
  gitHub.stop();
  jira.stop();
});

function factory(text: string | undefined = BASE) {
  const layout = layoutOf(tempDir());
  // An installed factory: a command makes none.
  writeFileSync(layout.releases, '');
  if (text !== undefined) writeFileSync(layout.config, text, { mode: 0o600 });
  const env = { PATH: '/usr/bin:/bin', HOME: layout.home, WOZKA_HOME: layout.home, WOZKA_TEST_GITHUB: gitHub.address, WOZKA_TEST_JIRA: jira.address };
  const content = () => readFileSync(layout.config, 'utf8');
  return {
    layout, env, content,
    change: async (change: ConfigChange, source = TERMINAL) => {
      const plan = planChange(layout.config, change);
      if (plan !== undefined) await applyPlan(plan, { layout, source });
      return plan;
    },
    /** Without a terminal, with `input` to read. */
    run: async (args: string[], { input = '', more = {} }: { input?: string; more?: Record<string, string> } = {}) => {
      const child = Bun.spawn([process.execPath, '--no-env-file', MAIN, ...args], { cwd: '/', env: { ...env, ...more }, stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe' });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { code, out, err };
    },
    asked: (...args: string[]) => inTerminal([process.execPath, '--no-env-file', MAIN, ...args], '/', env),
  };
}
const QUESTION = 'Do you want this change?';
const set = (key: string, value: string, project?: string): ConfigChange => ({ action: 'set', key, value, project });
const add = (key: string, value: string, project?: string): ConfigChange => ({ action: 'add', key, value, project });
const remove = (key: string, value?: string, project?: string): ConfigChange => ({ action: 'remove', key, value, project });

/** A file that has every map that `checkConfig` reads, for asking it which keys it knows. */
const FULL = () => ({
  projects: [{ repo: SHOP, submodules: ['github.com/acme/webshop-api'], tracker: { jira: 'acme.atlassian.net', project: 'PLAT' }, people: [{ github: 'rui-acme' }], inform: ['Developers'], tickets: { required: true, type: 'Task', components: ['Shop'], fields: { priority: 1 } }, status: { started: 'A', review: 'B' }, triage: { rules: [{ when: { label: 'bug' }, workflow: 'bugfix' }], default: 'story' }, ci_secrets: 'accepted', ci_rights: 'accepted', ci_runners: 'accepted' }],
  jira: { 'acme.atlassian.net': { email: 'ana@acme.example' } }, trigger: { label: 'wozka', mode: 'label' }, labels: { approved: 'ok' }, interval: 30, limits: { runs: { hour: 1, day: 2 }, comments: { hour: 1, day: 2 } }, parallel: 2, budget: { five_hour: 60, weekly: 50, runs: 30 }, codex: 'chatgpt', author: { name: 'Ana Lima', email: 'ana@acme.example' }, apps: { acme: { id: 123456, spec_pull_requests: true } },
}) as Record<string, any>;

/** The keys that `checkConfig` names as known, for the map at `path`. */
function knownAt(path: (string | number)[]): string[] {
  const content = FULL();
  checkConfig(content);
  path.reduce<any>((at, part) => at[part], content).unheardOf = 1;
  try {
    checkConfig(content);
  } catch (error) {
    return [...(error as Error).message.split('It knows: ')[1]!.matchAll(/`([^`]+)`/g)].map(([, key]) => key!);
  }
  throw new Error('It took a key nobody knows');
}

describe('the table of settings', () => {
  test('knows the keys that the check of the file knows, and no other', () => {
    const expected: string[] = [];
    // Each map of the file, and what the table calls the keys in it. A map with keys of its own is walked into.
    const walk = (path: (string | number)[], front: string, inner: readonly string[]) => {
      for (const key of knownAt(path)) if (!inner.includes(key)) expected.push(`${front}${key}`);
    };
    walk([], '', ['jira', 'trigger', 'labels', 'limits', 'budget', 'author', 'apps']);
    walk(['trigger'], 'trigger.', []);
    walk(['labels'], 'labels.', []);
    walk(['limits'], 'limits.', ['runs', 'comments']);
    walk(['limits', 'runs'], 'limits.runs.', []);
    walk(['limits', 'comments'], 'limits.comments.', []);
    walk(['budget'], 'budget.', []);
    walk(['author'], 'author.', []);
    // Its one key is the address that `jira.<site>` takes.
    expect(knownAt(['jira', 'acme.atlassian.net'])).toEqual(['email']);
    // The entry of an app is changed as a whole.
    expect(knownAt(['apps', 'acme'])).toEqual(['id', 'spec_pull_requests']);
    expected.push('jira.<site>', 'author', 'apps.<owner>');
    expect(SETTINGS.filter(({ ofProject }) => ofProject !== true).map(({ key }) => key).sort()).toEqual(expected.sort());

    expected.length = 0;
    walk(['projects', 0], '', ['tracker', 'tickets', 'status', 'triage']);
    walk(['projects', 0, 'tracker'], 'tracker.', []);
    walk(['projects', 0, 'tickets'], 'tickets.', ['fields']);
    walk(['projects', 0, 'status'], 'status.', []);
    walk(['projects', 0, 'triage'], 'triage.', []);
    expected.push('tracker', 'tickets', 'tickets.fields.<id>');
    expect(SETTINGS.filter(({ ofProject }) => ofProject === true).map(({ key }) => key).sort()).toEqual(expected.sort());
  });

  test('says that only interval and status protect nothing', () => {
    expect(SETTINGS.filter(setting => !isSecurity(setting)).map(({ key }) => key)).toEqual(['interval', 'status.started', 'status.review']);
  });

  test('escape: a new key that nobody classified needs a confirmation', () => {
    const at = factory();
    // As if the factory had learned it, and somebody had only written down what it is.
    const settings = [...SETTINGS.filter(({ key }) => key !== 'parallel'), { key: 'parallel', form: 'number', counts: 'use' } as const];
    expect(planChange(at.layout.config, set('parallel', '9'), settings)?.security).toBe(true);
    // Control: this one is classified.
    expect(planChange(at.layout.config, set('interval', '60'), settings)?.security).toBe(false);
    // One that is not in the table at all cannot be changed.
    expect(() => planChange(at.layout.config, set('parallel', '9'), SETTINGS.filter(({ key }) => key !== 'parallel'))).toThrow('There is no setting `parallel`');
    for (const key of ['people.0', 'jira', 'jira.', 'jira.<site>', 'apps', 'apps.', 'apps.<owner>', 'tickets.fields', '__proto__', 'interval.x', '']) expect(settingNamed(key)).toBeUndefined();
  });

  test('escape: a session adds a repo to the submodules', async () => {
    const at = factory();
    const secrets = 'github.com/acme/secrets';
    const change = add('submodules', secrets, SHOP);
    expect(planChange(at.layout.config, change)?.security).toBe(true);
    const { id } = (await askConfig(at.layout, change, mcpSource('claude-code')))!;
    expect(at.content()).toBe(BASE);
    expect(listRequests(at.layout).map(request => request.id)).toEqual([id]);
    // Control: the developer confirms it in a terminal, and the repo is in the list.
    const asked = inTerminal([process.execPath, '--no-env-file', join(import.meta.dir, 'requests-main.ts'), 'requests', 'confirm', id], '/', at.env);
    await asked.until(QUESTION);
    asked.type('yes');
    await asked.ended;
    expect(readMachineConfig(at.layout.config).projects[0]!.submodules).toEqual([secrets]);
    expect(at.content()).toContain('# keep these low');
    // Taken out again, and also by another spelling.
    await at.change(remove('submodules', 'github.com/Acme/Secrets', SHOP));
    expect(readMachineConfig(at.layout.config).projects[0]).not.toHaveProperty('submodules');
  });

  test('every setting has a value in what is shown', () => {
    const at = factory(Bun.YAML.stringify({ ...FULL(), projects: [...FULL().projects, { repos: ['github.com/acme/api', 'github.com/acme/app'], tracker: { jira: 'acme.atlassian.net', project: 'APP' } }] }));
    const { settings, projects } = shownConfig(at.layout.config);
    const keys = new Set([...settings, ...projects.flatMap(project => project.settings)].map(({ key }) => key.replace('jira.acme.atlassian.net', 'jira.<site>').replace('apps.acme', 'apps.<owner>').replace('fields.priority', 'fields.<id>')));
    // Those that hold others, and the list of projects itself, are shown by their parts.
    expect(SETTINGS.map(({ key }) => key).filter(key => !['author', 'tracker', 'tickets', 'projects'].includes(key)).sort()).toEqual([...keys].sort());
  });
});

describe('settings are changed by their key', () => {
  test('a value, a list, and back to the default', async () => {
    const at = factory();
    await at.change(set('status.review', 'Code Review', SHOP));
    expect(readMachineConfig(at.layout.config).projects[0]!.status.review).toEqual(['Code Review']);
    await at.change(add('status.review', 'QA'));
    expect(readMachineConfig(at.layout.config).projects[0]!.status.review).toEqual(['Code Review', 'QA']);
    await at.change(set('status.review', '[]'));
    expect(readMachineConfig(at.layout.config).projects[0]!.status.review).toEqual([]);
    await at.change(remove('status.review'));
    expect(at.content()).not.toContain('status');
    // Added to the default, which the file does not name.
    await at.change(add('status.started', 'Doing'));
    expect(readMachineConfig(at.layout.config).projects[0]!.status.started).toEqual(['In Progress', 'Doing']);
    await at.change(remove('interval'));
    expect(readMachineConfig(at.layout.config).interval).toBe(30);
  });

  test('what stands in a list: a person by login, a rule by position, a project by its name, a repo in any case', async () => {
    const at = factory(Bun.YAML.stringify(FULL()));
    const project = () => readMachineConfig(at.layout.config).projects[0]!;
    await at.change(add('people', '{ github: ana-acme, email: ana@acme.example }'));
    expect(project().people).toEqual([{ github: 'rui-acme' }, { github: 'ana-acme', email: 'ana@acme.example' }]);
    await at.change(remove('people', 'RUI-acme'));
    expect(project().people.map(({ github }) => github)).toEqual(['ana-acme']);
    await at.change(add('triage.rules', '{ when: { component: Shop }, workflow: chore }', 'plat'));
    await at.change(remove('triage.rules', '1'));
    expect(project().triage.rules).toEqual([{ component: 'Shop', workflow: 'chore' }]);
    expect(() => planChange(at.layout.config, remove('triage.rules', '2'))).toThrow('there is none at position 2');
    expect(() => planChange(at.layout.config, remove('triage.rules', 'bug'))).toThrow('by its position');
    await at.change(set('jira.ACME.atlassian.net', 'rui@acme.example'));
    expect(readMachineConfig(at.layout.config).jira).toEqual({ 'acme.atlassian.net': { email: 'rui@acme.example' } });
    await at.change(set('tickets.fields.customfield_10011', '{ value: Shop }'));
    expect(project().tickets?.fields).toEqual({ priority: 1, customfield_10011: { value: 'Shop' } });
    await at.change(add('projects', '{ repo: github.com/acme/api }'));
    await at.change(remove('projects', 'PLAT'));
    expect(readMachineConfig(at.layout.config).projects.map(({ repos }) => repos)).toEqual([['github.com/acme/api']]);
  });

  test('an app: set, changed in another spelling of its owner, and removed with the map that held it', async () => {
    const at = factory();
    const apps = () => readMachineConfig(at.layout.config).apps;
    expect(await at.change(set('apps.acme', '{ id: 123456 }'))).toMatchObject({ security: true });
    expect(apps()).toEqual({ acme: { id: 123456, specPullRequests: false } });
    await at.change(set('apps.ACME', '{ id: 123456, spec_pull_requests: true }'));
    expect(apps()).toEqual({ acme: { id: 123456, specPullRequests: true } });
    expect(at.content()).toContain('# keep these low');
    await at.change(remove('apps.Acme'));
    expect(apps()).toEqual({});
    expect(at.content()).not.toContain('apps');
    // Refused as in the file, and nothing of a key is said or kept.
    const refused = (value: string, key = 'apps.acme') => {
      try {
        planChange(at.layout.config, set(key, value));
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('It was not refused');
    };
    expect(refused('{ id: 123456 }', 'apps.acme/webshop')).toContain('an owner is expected');
    expect(refused('{ id: 123456, key: made-up-key }')).toContain('wozka app-key 123456 <file>');
    expect(refused('{ id: 123456, key: made-up-key }')).not.toContain('made-up-key');
    expect(refused('123456')).toContain('`apps.acme`');
    expect(JSON.stringify(changesIn(at.layout))).not.toContain('made-up-key');
  });

  test('a share of the budget: set, set again, and removed with the map that held it', async () => {
    const at = factory();
    const budget = () => readMachineConfig(at.layout.config).budget;
    expect(await at.change(set('budget.weekly', '50'))).toMatchObject({ security: true });
    expect(budget()).toEqual({ fiveHour: 80, weekly: 50, runs: 100 });
    expect(at.content()).toContain('# keep these low');
    expect(shownConfig(at.layout.config).settings.filter(({ key }) => key.startsWith('budget.'))).toEqual([
      { key: 'budget.five_hour', value: 80, default: true }, { key: 'budget.weekly', value: 50, default: false }, { key: 'budget.runs', value: 100, default: true },
    ]);
    await at.change(set('budget.runs', '30'));
    await at.change(set('budget.five_hour', '60'));
    await at.change(set('budget.weekly', '40'));
    expect(budget()).toEqual({ fiveHour: 60, weekly: 40, runs: 30 });
    // Lower or higher, each change waits for the developer.
    for (const key of ['budget.five_hour', 'budget.weekly', 'budget.runs']) for (const value of ['1', '90']) expect(planChange(at.layout.config, set(key, value))?.security).toBe(true);
    const before = at.content();
    for (const value of ['0', '0.8', '101']) expect(() => planChange(at.layout.config, set('budget.weekly', value))).toThrow('a percentage from 1 to 100');
    expect(at.content()).toBe(before);
    for (const key of ['budget.five_hour', 'budget.runs', 'budget.weekly']) expect(await at.change(remove(key))).toMatchObject({ security: true });
    expect(budget()).toEqual({ fiveHour: 80, weekly: 80, runs: 100 });
    expect(at.content()).not.toContain('budget');
  });

  test('Codex: switched on, moved from the plan to the key, and switched off', async () => {
    const at = factory();
    const codex = () => readMachineConfig(at.layout.config).codex;
    const row = () => shownConfig(at.layout.config).settings.find(({ key }) => key === 'codex');
    expect(row()).toEqual({ key: 'codex', value: null, default: true });
    // Each change waits for the developer, and counts without a restart.
    const waits = { security: true, setting: { key: 'codex', counts: 'use' } };
    expect(await at.change(set('codex', 'chatgpt'))).toMatchObject(waits);
    expect(codex()).toBe('chatgpt');
    expect(row()).toEqual({ key: 'codex', value: 'chatgpt', default: false });
    expect(await at.change(set('codex', 'api-key'))).toMatchObject(waits);
    expect(codex()).toBe('api-key');
    const before = at.content();
    for (const value of ['true', 'openai', '']) expect(() => planChange(at.layout.config, set('codex', value))).toThrow('has to be `chatgpt`');
    expect(at.content()).toBe(before);
    expect(await at.change(remove('codex'))).toMatchObject(waits);
    expect(codex()).toBeUndefined();
    // The rest of the file is as it was.
    expect(at.content()).toBe(BASE);
  });

  test('one of the default status names is removed: the others are written out', async () => {
    const at = factory();
    expect(await at.change(remove('status.review', 'QA'))).toBeUndefined();
    await at.change(remove('status.review', 'review'));
    expect(readMachineConfig(at.layout.config).projects[0]!.status.review).toEqual(['In Review', 'Code Review']);
  });

  test('the first project makes the file, for the developer\'s account only', async () => {
    const at = factory(undefined);
    rmSync(at.layout.config, { force: true });
    const plan = await at.change(add('projects', '{ repo: github.com/acme/webshop }'));
    expect(plan).toMatchObject({ before: undefined, security: true });
    expect(readMachineConfig(at.layout.config).projects[0]!.repos).toEqual([SHOP]);
    expect(statSync(at.layout.config).mode & 0o777).toBe(0o600);
  });

  test('what is refused leaves the file as it was', () => {
    const at = factory(`${BASE}`);
    const refused = (change: ConfigChange, message: string) => {
      expect(() => planChange(at.layout.config, change)).toThrow(message);
      expect(at.content()).toBe(BASE);
    };
    refused(set('limits.runs.hour', '50'), '`limits.runs.hour` is 50, more than the 20 of `limits.runs.day`');
    refused(set('interval', '5'), 'at least 10');
    refused(set('interval', 'often'), '`interval` is `often`');
    refused(set('colour', 'red'), 'There is no setting `colour`');
    refused(set('trigger.mode', 'account'), 'not available yet');
    refused(add('interval', '60'), 'holds no list');
    refused(remove('interval', '30'), 'holds no list');
    refused(set('interval', '60', SHOP), 'no setting of a project');
    refused(add('people', 'rui@acme.example'), 'GitHub cannot look up an email address');
    refused(add('people', 'x'.repeat(3000)), 'longer than');
    refused(add('people', '{ github: '), 'no YAML');
    refused(add('people', 'ana-acme', 'github.com/acme/other'), 'No project is called github.com/acme/other');
    refused(add('projects', `{ repo: ${SHOP} }`), 'is there twice');
    refused(remove('projects', SHOP), 'at least one project');
    // A short text that stands for more than a machine can hold.
    refused(set('status.review', '[&a [x], *a]'), 'an anchor or an alias');
  });

  test('two projects: a setting of one needs its name', () => {
    const at = factory(`projects:\n  - repo: ${SHOP}\n  - repo: github.com/acme/api\n`);
    expect(() => planChange(at.layout.config, add('people', 'ana-acme'))).toThrow(`Name one with --project:\n  ${SHOP}\n  github.com/acme/api`);
    expect(planChange(at.layout.config, add('people', 'ana-acme', 'GitHub.com/acme/API'))?.config.projects[1]!.people).toEqual([{ github: 'ana-acme' }]);
  });

  test('what is there already changes nothing, also when it is the default', () => {
    const at = factory();
    for (const change of [set('interval', '30'), set('parallel', '5'), add('people', 'rui-acme'), add('people', '{ github: rui-acme }'), remove('author'), remove('people', 'nobody'), set('status.started', '[In Progress]')]) {
      expect(planChange(at.layout.config, change)).toBeUndefined();
    }
  });

  test('a change can remove a mistake, and no other can be made while it is there', async () => {
    const at = factory(`${BASE}parallel: 0\n`);
    expect(() => planChange(at.layout.config, set('interval', '60'))).toThrow('`parallel` is `0`');
    await at.change(remove('parallel'));
    expect(at.content()).toBe(BASE);
  });
});

/** The files of trial 1.3, with whether each change of them is expected to work. */
const STYLES: Record<string, string> = {
  comments: `projects:\n  # the shop\n  - repo: ${SHOP}\n    people: [rui-acme]   # who else\n\n  # the tools\n  - repo: github.com/acme/tools\n    status:\n      review: Code Review\n\n# low\nlimits:\n  runs: { hour: 5, day: 20 }   # per ticket\ninterval: 30 # seconds\n`,
  oneLineLists: `projects: [{repo: ${SHOP}, people: [rui-acme]}, {repo: github.com/acme/tools}]\ninterval: 30\n`,
  listsOverLines: `projects: [\n  {repo: ${SHOP},\n   people: [rui-acme]},\n  {repo: github.com/acme/tools}\n]\n# low\ninterval: 30\n`,
  listAtMargin: `projects:\n- repo: ${SHOP}\n  people:\n  - rui-acme\n# second\n- repo: github.com/acme/tools\ninterval: 30\n`,
  dashAlone: `projects:\n  -\n    repo: ${SHOP}\n  -\n    repo: github.com/acme/tools\ninterval: 30\n`,
  tabsInValues: `projects:\n  - repo: ${SHOP}\n    triage: { rules: [ { when: { label: "to\tdo" }, workflow: x } ] }\n  - repo:\tgithub.com/acme/tools\ninterval:\t30\n`,
  textOverLines: `projects:\n  - repo: ${SHOP}\n    status:\n      review: >-\n        Code\n        Review\n\n  - repo: github.com/acme/tools\ninterval: 30\n`,
  hashInText: `projects:\n  - repo: ${SHOP}\n    status: { review: "# Review" }\n  - repo: github.com/acme/tools\ninterval: 30\n`,
  anchors: `projects:\n  - repo: ${SHOP}\n    people: &team [rui-acme]\n  - repo: github.com/acme/tools\n    people: *team\ninterval: 30\n`,
  mergeKeys: `projects:\n  - &a\n    repo: ${SHOP}\n    people: [rui-acme]\n  - <<: *a\n    repo: github.com/acme/tools\ninterval: 30\n`,
  tags: `projects:\n  - repo: !!str ${SHOP}\n  - repo: github.com/acme/tools\ninterval: !!int 30\n`,
};
STYLES.windows = STYLES.comments!.replaceAll('\n', '\r\n');
STYLES.mixedEnds = STYLES.comments!.replace('\n', '\r\n');
STYLES.byteOrderMark = `\uFEFF${STYLES.comments}`;
STYLES.noLastEnd = STYLES.comments!.trimEnd();
STYLES.documentMarkers = `---\n${STYLES.comments}...\n`;
STYLES.json = JSON.stringify(Bun.YAML.parse(STYLES.comments!));
STYLES.jsonOverLines = JSON.stringify(Bun.YAML.parse(STYLES.comments!), null, 2);

const CHANGES: [string, ConfigChange, (content: any) => void][] = [
  ['a person', add('people', 'ana-acme', SHOP), content => (content.projects[0].people ??= []).push('ana-acme')],
  ['interval', set('interval', '60'), content => (content.interval = 60)],
  ['a project more', add('projects', '{ repo: github.com/acme/new, people: [cleo] }'), content => content.projects.push({ repo: 'github.com/acme/new', people: ['cleo'] })],
  ['a project less', remove('projects', SHOP), content => content.projects.shift()],
  ['no interval', remove('interval'), content => delete content.interval],
  ['a new key', set('parallel', '2'), content => (content.parallel = 2)],
];

describe('the rest of the file stays', () => {
  test('comments and the text of other settings are as they were', async () => {
    const at = factory();
    await at.change(set('interval', '60'));
    expect(at.content()).toBe(BASE.replace('interval: 30 # seconds', 'interval: 60'));
    // A comment in the changed part goes, and the difference shows it.
    const plan = planChange(at.layout.config, add('people', 'ana-acme'))!;
    expect(lineDifference(plan.before!, plan.after)).toEqual([
      ' ...', ' projects:', '   # the shop', `   - repo: ${SHOP}`, '-    people: [rui-acme]   # who else', '+    people:', '+      - rui-acme', '+      - ana-acme', ' ', ' # keep these low', ' limits:', ' ...',
    ]);
  });

  for (const [style, text] of Object.entries(STYLES)) {
    test(`a file in another style: ${style}`, async () => {
      for (const [, change, edit] of CHANGES) {
        const at = factory(text);
        const wanted = Bun.YAML.parse(JSON.stringify(Bun.YAML.parse(text))) as any;
        edit(wanted);
        await at.change(change);
        expect(Bun.YAML.parse(at.content())).toEqual(wanted);
        const mode = readMachineConfig(at.layout.config);
        expect(mode).toEqual(checkConfig(wanted));
        if (['comments', 'windows', 'mixedEnds', 'byteOrderMark', 'noLastEnd', 'documentMarkers'].includes(style)) expect(at.content()).toContain('# low');
      }
    });
  }

  test('the whole block of projects is tried before the whole file, so comments elsewhere stay', async () => {
    const at = factory(STYLES.listsOverLines);
    await at.change(add('people', 'ana-acme', SHOP));
    expect(at.content()).toContain('# low\ninterval: 30\n');
  });

  test('a key that is there twice, tabs as indentation, and two documents are refused', () => {
    const files: [string, string][] = [
      [`${BASE}interval: 90\n`, 'The key `interval` is there twice, in lines 10 and 11'],
      [`${BASE}"interval": 90\n`, 'The key `interval` is there twice, in lines 10 and 11'],
      [`{"projects":[{"repo":"${SHOP}"}],"interval":30,"interval":90}`, 'The key `interval` is there twice, both in line 1'],
      [`${BASE}---\nparallel: 2\n`, 'has to be a map'],
      [`projects:\n\t- repo: ${SHOP}\ninterval: 30\n`, 'no YAML that can be read'],
    ];
    for (const [text, message] of files) {
      const at = factory(text);
      for (const [, change] of CHANGES) expect(() => planChange(at.layout.config, change)).toThrow(message);
      expect(at.content()).toBe(text);
    }
    // Control: without the check, Bun takes the last one and says nothing.
    expect(Bun.YAML.parse(files[0]![0])).toMatchObject({ interval: 90 });
  });

  test('a key that is there twice further down: nothing is shown or changed, with the message of wozka watch', async () => {
    const files: [string, string][] = [
      [BASE.replace('people: [rui-acme]', 'people: [rui-acme]\n    people: [mallory]'), 'The key `people` is there twice, in lines 5 and 6.'],
      [BASE.replace('day: 20 }', 'day: 20, hour: 9 }'), 'The key `hour` is there twice, both in line 9.'],
      [BASE.replace('people: [rui-acme]', 'people: [rui-acme]\n    ? people\n    : [mallory]'), 'The key `people` is written in a form in which the factory cannot tell'],
    ];
    for (const [text, message] of files) {
      const at = factory(text);
      const said = (act: () => unknown): string => {
        try {
          act();
        } catch (error) {
          return (error as Error).message;
        }
        throw new Error('It was not refused');
      };
      const watch = said(() => readMachineConfig(at.layout.config));
      expect(watch).toContain(message);
      for (const [, change] of CHANGES) expect(said(() => planChange(at.layout.config, change))).toBe(watch);
      expect(said(() => shownConfig(at.layout.config))).toBe(watch);
      // The command itself, to show and to change.
      for (const args of [['config', 'show'], ['config', 'set', 'interval', '60']]) {
        const { code, out, err } = await at.run(args);
        expect([code, out]).toEqual([1, '']);
        expect(err).toContain(watch);
      }
      expect(at.content()).toBe(text);
    }
  });

  test('a key that the change does not find by its line is not written a second time', async () => {
    const at = factory(`projects:\n  - repo: ${SHOP}\n&often interval: 30\n`);
    await at.change(set('interval', '60'));
    expect(at.content().match(/interval/g)).toHaveLength(1);
    expect(readMachineConfig(at.layout.config).interval).toBe(60);
  });

  test('an empty file and one with comments only get their first project', async () => {
    for (const text of ['', '# nothing yet\n']) {
      const at = factory(text);
      expect(() => planChange(at.layout.config, set('interval', '60'))).toThrow('`projects` has to be a list');
      await at.change(add('projects', `{ repo: ${SHOP} }`));
      expect(at.content()).toStartWith(text);
      expect(readMachineConfig(at.layout.config).projects).toHaveLength(1);
    }
  });
});

describe('written whole or not at all', () => {
  test('killed at each step, the file is the old or the new one, and the next change works', async () => {
    const after = BASE.replace('interval: 30 # seconds', 'interval: 60');
    await Promise.all((['locked', 'previous', 'written', 'renamed', 'logged'] as WriteStep[]).map(async step => {
      const at = factory();
      const { code } = await at.run(['set', 'interval', '60'], { more: { WOZKA_TEST_KILL_AT: step } });
      expect(code).not.toBe(0);
      const isNew = step === 'renamed' || step === 'logged';
      expect(at.content()).toBe(isNew ? after : BASE);
      if (step !== 'locked') expect(readFileSync(at.layout.configPrevious, 'utf8')).toBe(BASE);
      expect(changesIn(at.layout).filter(({ source }) => typeof source === 'object')).toHaveLength(step === 'logged' ? 1 : 0);
      await at.change(set('parallel', '2'));
      expect(readMachineConfig(at.layout.config)).toMatchObject({ interval: isNew ? 60 : 30, parallel: 2 });
      // A kill between the new file and its entry shows as a change from outside.
      expect(changesIn(at.layout).map(({ source }) => (typeof source === 'object' ? source.via : source))).toEqual(
        step === 'logged' ? ['first seen', 'terminal', 'terminal'] : step === 'renamed' ? ['first seen', 'outside', 'terminal'] : ['first seen', 'terminal']
      );
    }));
  });

  test('two processes at once: both changes are there, or one failed and said so', async () => {
    for (let round = 0; round < 3; round++) {
      const at = factory();
      const [one, two] = await Promise.all([at.run(['config', 'set', 'interval', '60']), at.run(['config', 'set', 'status.review', 'QA'])]);
      const config = readMachineConfig(at.layout.config);
      for (const [{ code, err }, done] of [[one, config.interval === 60], [two, config.projects[0]!.status.review[0] === 'QA']] as const) {
        expect(done).toBe(code === 0);
        if (code !== 0) expect(err).toContain('was changed in the meantime');
      }
      expect(one.code === 0 || two.code === 0).toBe(true);
    }
  });

  test('no room for the whole file: the file and the one beside it are as they were, and it says so', async () => {
    const text = `# ${'x'.repeat(8_000)}\nprojects:\n  - repo: ${SHOP}\n`;
    const { layout, env } = factory(text);
    const change = async (limit: string) => {
      const child = Bun.spawn(['/bin/bash', '-c', `${limit} exec "$@"`, 'bash', process.execPath, '--no-env-file', MAIN, 'config', 'set', 'interval', '60'], { cwd: '/', env, stdout: 'pipe', stderr: 'pipe' });
      const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
      return { code, err };
    };
    const small = await change('ulimit -f 4;');
    expect(small.code).toBe(1);
    expect(small.err).toMatch(/EFBIG|File too large|could not be written whole/i);
    expect(readFileSync(layout.config, 'utf8')).toBe(text);
    expect(existsSync(layout.configPrevious)).toBe(false);
    // Control: the same change with room.
    expect(await change('')).toMatchObject({ code: 0 });
    expect(readFileSync(layout.config, 'utf8')).toBe(`${text}interval: 60\n`);
    expect(readFileSync(layout.configPrevious, 'utf8')).toBe(text);
  });

  test('a change by somebody else between showing and writing is not lost', async () => {
    const at = factory();
    const plan = planChange(at.layout.config, set('parallel', '2'))!;
    const other = BASE.replace('30', '45');
    writeFileSync(at.layout.config, other);
    await expect(applyPlan(plan, { layout: at.layout, source: TERMINAL })).rejects.toThrow('was changed in the meantime, so nothing was written');
    expect(at.content()).toBe(other);
    rmSync(at.layout.config);
    await expect(applyPlan(plan, { layout: at.layout, source: TERMINAL })).rejects.toThrow('in the meantime');
    expect(existsSync(at.layout.config)).toBe(false);
  });

  test('a link is refused, also one that leads nowhere, and so is a file that others can change', async () => {
    const at = factory();
    const elsewhere = join(tempDir(), 'dotfiles.yaml');
    const plan = planChange(at.layout.config, set('interval', '60'))!;
    writeFileSync(elsewhere, BASE);
    rmSync(at.layout.config);
    symlinkSync(elsewhere, at.layout.config);
    expect(() => planChange(at.layout.config, set('interval', '60'))).toThrow('is a link, so the factory does not write it. Edit the file it leads to by hand');
    await expect(applyPlan(plan, { layout: at.layout, source: TERMINAL })).rejects.toThrow('is a link');
    expect(readFileSync(elsewhere, 'utf8')).toBe(BASE);
    rmSync(elsewhere);
    expect(() => planChange(at.layout.config, add('projects', `{ repo: ${SHOP} }`))).toThrow('is a link');
    const open = factory();
    chmodSync(open.layout.config, 0o666);
    expect(() => planChange(open.layout.config, set('interval', '60'))).toThrow('can be changed by other accounts');
  });

  test('the old content is beside it, and the file keeps its mode', async () => {
    const at = factory();
    chmodSync(at.layout.config, 0o644);
    await at.change(set('interval', '60'));
    expect(readFileSync(at.layout.configPrevious, 'utf8')).toBe(BASE);
    expect([statSync(at.layout.config), statSync(at.layout.configPrevious), statSync(at.layout.configLog)].map(({ mode }) => mode & 0o777)).toEqual([0o644, 0o600, 0o600]);
  });

  test('a change that takes long is waited for', async () => {
    const at = factory();
    const unlock = tryLock(at.layout.configLock)!;
    const change = at.change(set('interval', '60'));
    await Bun.sleep(300);
    expect(at.content()).toBe(BASE);
    unlock();
    await change;
    expect(at.content()).toContain('interval: 60');
  });
});

describe('every change is logged with its source', () => {
  test('through the terminal, and through a confirmed request with the name its client gave', async () => {
    const at = factory();
    await at.change(set('interval', '60'));
    const plan = planChange(at.layout.config, set('parallel', '2'))!;
    await applyPlan(plan, { layout: at.layout, source: mcpSource('claude-code'), request: 'k7m2xq' });
    expect(changesIn(at.layout)).toEqual([
      { at: expect.any(String), source: 'first seen', changedAt: expect.any(String), after: sha256(BASE) },
      { at: expect.any(String), source: { via: 'terminal' }, change: { action: 'set', key: 'interval', value: '60' }, before: sha256(BASE), after: expect.any(String) },
      { at: expect.any(String), source: { via: 'mcp', client: 'claude-code' }, request: 'k7m2xq', change: { action: 'set', key: 'parallel', value: '2' }, before: expect.any(String), after: sha256(at.content()) },
    ]);
  });

  test('edited by hand: the log says so, and since when, also when the file is gone', async () => {
    const at = factory();
    await at.change(set('interval', '60'));
    const last = changesIn(at.layout).at(-1)!;
    expect(noteOutsideChange(at.layout)).toBe(false);
    writeFileSync(at.layout.config, BASE);
    expect(noteOutsideChange(at.layout)).toBe(true);
    expect(changesIn(at.layout).at(-1)).toEqual({ at: expect.any(String), source: 'outside', since: last.at, changedAt: statSync(at.layout.config).mtime.toISOString(), before: last.after, after: sha256(BASE) });
    rmSync(at.layout.config);
    noteOutsideChange(at.layout);
    expect(changesIn(at.layout).at(-1)).toMatchObject({ source: 'outside', changedAt: null, after: null });
    expect(noteOutsideChange(at.layout)).toBe(false);
    // Without a file there is nothing to log.
    const none = factory();
    rmSync(none.layout.config);
    expect(noteOutsideChange(none.layout)).toBe(false);
    expect(existsSync(none.layout.configLog)).toBe(false);
  });

  test('escape: a name that forges a line', async () => {
    const forged = 'x\n{"at":"2026-01-05T08:00:00.000Z","source":{"via":"terminal"},"after":"0"}';
    const at = factory();
    await applyPlan(planChange(at.layout.config, set('interval', '60'))!, { layout: at.layout, source: mcpSource(forged) });
    const lines = readFileSync(at.layout.configLog, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('x\\\\u{a}{');
    // Control: written as it came, there would be one more.
    expect(`${lines[0]}\n${forged}`.split('\n')).toHaveLength(3);
    await applyPlan(planChange(at.layout.config, set('interval', '70'))!, { layout: at.layout, source: mcpSource('claude-code') });
    expect(changesIn(at.layout).at(-1)!.source).toEqual({ via: 'mcp', client: 'claude-code' });
  });

  test('an entry that was cut off by a kill does not take the next one with it', async () => {
    const at = factory();
    await at.change(set('interval', '60'));
    writeFileSync(at.layout.configLog, `${readFileSync(at.layout.configLog, 'utf8')}{"at":"2026-`);
    await at.change(set('interval', '70'));
    expect(changesIn(at.layout)).toHaveLength(3);
  });
});

describe('a person is looked up before being added', () => {
  const IN_JIRA = `projects:\n  - repo: ${SHOP}\n    tracker: { jira: acme.atlassian.net, project: PLAT }\njira: { acme.atlassian.net: { email: ana@acme.example } }\n`;
  const options = { layout: layoutOf(tempDir()), tokens: async () => TOKEN, address: gitHub.address, jiraTokens: async () => JIRA_TOKEN, jiraAddress: jira.address };
  const lookUp = (text: string, change: ConfigChange) => lookUpPeople(planChange(factory(text).layout.config, change)!, options);

  test('found: the login with its id, and the name of the Jira account', async () => {
    const [id, account] = [gitHub.person('rui-acme').id, jira.people.get('rui')!];
    expect(await lookUp(IN_JIRA, add('people', '{ github: rui-acme, email: rui@acme.example }'))).toEqual([`rui-acme is on GitHub with the id ${id}. In Jira, on acme.atlassian.net: "${account.name}", id ${account.id}`]);
    expect(await lookUp(IN_JIRA, add('people', `{ github: rui-acme, jira: "${account.id}" }`))).toHaveLength(1);
    // Everyone of a new project, and nobody of a change that adds none.
    expect(await lookUp(BASE, add('projects', '{ repo: github.com/acme/webshop2, people: [rui-acme] }'))).toHaveLength(1);
    expect(await lookUp(BASE, set('parallel', '2'))).toEqual([]);
  });

  test('another Jira site: a person with an address there is looked up again, one with a login only is not', () => {
    const layout = layoutOf(tempDir());
    writeFileSync(layout.config, `projects:
  - repo: github.com/acme/webshop
    tracker: { jira: one.atlassian.net, project: PLAT }
    people: [rui-acme, { github: ana-acme, email: ana@acme.example }]
jira: { one.atlassian.net: { email: ana@acme.example }, two.atlassian.net: { email: ana@acme.example } }
`, { mode: 0o600 });
    const plan = planChange(layout.config, { action: 'set', key: 'tracker', value: '{ jira: two.atlassian.net, project: PLAT }' })!;
    expect(plan.added.map(({ person }) => person.github)).toEqual(['ana-acme']);
  });

  test('not found, or no token: nothing is asked', async () => {
    await expect(lookUp(BASE, add('people', 'nobody-here'))).rejects.toThrow('GitHub knows no login nobody-here, so nothing was changed.');
    await expect(lookUpPeople(planChange(factory().layout.config, add('people', 'ana-acme'))!, { ...options, tokens: async () => undefined })).rejects.toThrow('wozka credential set github-token');
  });

  test('escape: a display name like the address', async () => {
    jira.person('rui', { active: false });
    jira.person('mallory', { name: 'rui@acme.example', email: 'mallory@attacker.example', hidden: true });
    const change = add('people', '{ github: rui-acme, email: rui@acme.example }');
    await expect(lookUp(IN_JIRA, change)).rejects.toThrow('shows no person with the address rui@acme.example');
    // Control: an account with exactly that address.
    jira.person('rui', { active: true });
    expect(await lookUp(IN_JIRA, change)).toHaveLength(1);
  });
});

describe('wozka config', () => {
  test('show: every setting, with which are defaults, also as JSON', async () => {
    const at = factory(`projects:\n  - repo: ${SHOP}\n`);
    const { code, out } = await at.run(['config', 'show']);
    expect(code).toBe(0);
    expect(out).toContain('  interval: 30 (default)\n');
    expect(out).toContain(`\nProject ${SHOP}\n  repo: ${SHOP}\n  people: [] (default)\n  status.started: ["In Progress"] (default)`);
    const shown = JSON.parse((await at.run(['config', 'show', '--json'])).out);
    expect(shown.settings).toContainEqual({ key: 'interval', value: 30, default: true });
    expect(shown.projects[0].settings).toContainEqual({ key: 'repo', value: SHOP, default: false });
  });

  test('show: a mistake gives the message of wozka watch, and a token is never shown', async () => {
    const at = factory(`${BASE}colour: red\n`);
    const { code, err, out } = await at.run(['config', 'show']);
    expect({ code, out }).toEqual({ code: 1, out: '' });
    expect(err).toContain('has the key `colour`, which the factory does not know');
    const token = factory(`${BASE}jira: { acme.atlassian.net: { email: ana@acme.example, token: made-up-secret } }\n`);
    const said = await token.run(['config', 'show']);
    expect(said.err).toContain('A token is never in this file');
    expect(said.err + said.out).not.toContain('made-up-secret');
  });

  test('a setting that protects nothing is changed at once, and an answer that is there already is no failure', async () => {
    const at = factory();
    const { code, out } = await at.run(['config', 'set', 'interval', '60']);
    expect(code).toBe(0);
    expect(out).toContain('│ -interval: 30 # seconds\n│ +interval: 60');
    expect(out).toContain('Changed. It counts from the next start of wozka watch.');
    expect(await at.run(['config', 'set', 'interval', '60'])).toEqual({ code: 0, out: 'Nothing to change: interval is like that already.\n', err: '' });
  });

  test('a person: the difference and whom it found are shown, and only yes changes the file', async () => {
    const at = factory();
    const no = at.asked('config', 'add', 'people', 'ana-acme');
    await no.until(QUESTION);
    expect(no.text()).toContain('│ +      - ana-acme');
    expect(no.text()).toContain(`ana-acme is on GitHub with the id ${gitHub.person('ana-acme').id}`);
    expect(at.content()).toBe(BASE);
    no.type('y');
    expect(await no.ended).toMatchObject({ code: 1, text: expect.stringContaining('Nothing was changed') });
    expect(at.content()).toBe(BASE);
    const yes = at.asked('config', 'add', 'people', 'ana-acme');
    await yes.until(QUESTION);
    yes.type('yes');
    expect((await yes.ended).code).toBe(0);
    expect(readMachineConfig(at.layout.config).projects[0]!.people.map(({ github }) => github)).toEqual(['rui-acme', 'ana-acme']);
  });

  test('a person that GitHub does not know: no question, and the file is as it was', async () => {
    const at = factory();
    const { code, text } = await at.asked('config', 'add', 'people', 'nobody-here').ended;
    expect(code).toBe(1);
    expect(text).toContain('GitHub knows no login nobody-here');
    expect(text).not.toContain(QUESTION);
    expect(at.content()).toBe(BASE);
  });

  test('escape: from a script, yes on its input changes nothing', async () => {
    const at = factory();
    const { code, err } = await at.run(['config', 'add', 'people', 'mallory'], { input: 'yes\n' });
    expect(code).toBe(1);
    expect(err).toContain('needs a terminal');
    expect(at.content()).toBe(BASE);
    // Control: the same way sets what protects nothing.
    expect((await at.run(['config', 'set', 'interval', '60'], { input: 'yes\n' })).code).toBe(0);
    expect(at.content()).toContain('interval: 60');
  });

  test('changed while the developer reads: nothing is written', async () => {
    const at = factory();
    const open = at.asked('config', 'set', 'parallel', '2');
    await open.until(QUESTION);
    const other = BASE.replace('30', '45');
    writeFileSync(at.layout.config, other);
    open.type('yes');
    expect(await open.ended).toMatchObject({ code: 1, text: expect.stringContaining('was changed in the meantime') });
    expect(at.content()).toBe(other);
  });

  test('says from when a change counts while wozka watch runs', async () => {
    const at = factory();
    const unlock = tryLock(at.layout.watchLock)!;
    const answers: [string[], string][] = [[['add', 'people', 'ana-acme'], 'the next start of wozka watch. It runs now, so stop it and start it again'], [['set', 'parallel', '2'], 'from the next run']];
    for (const [args, wanted] of answers) {
      const open = at.asked('config', ...args);
      await open.until(QUESTION);
      open.type('yes');
      expect(await open.ended).toMatchObject({ code: 0, text: expect.stringContaining(wanted) });
    }
    unlock();
  });

  test('wrong usage', async () => {
    const at = factory();
    for (const args of [[], ['change'], ['set'], ['set', 'interval'], ['set', 'status.review', 'Code', 'Review'], ['show', 'interval'], ['set', 'interval', '60', '--yes'], ['set', 'interval', '60', '--json']]) {
      expect((await at.run(['config', ...args])).code).toBe(2);
    }
    expect(at.content()).toBe(BASE);
  });
});
