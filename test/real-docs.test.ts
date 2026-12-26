// What the docs say about what was tried with real parts (specs factory-release, test-harness and usage-budget): the marks of
// the parts that were never tried, how the run with every part real is started, and the numbers of the budget.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_BUDGET } from '../src/config/machine.ts';

const root = join(import.meta.dir, '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

describe('what was never tried is marked experimental', () => {
  /** An entry goes only together with a dated line on the part's page about what passed. */
  const PARTS = [
    { page: 'docs/jira.md', mark: '**Experimental:** not tried yet with a real Jira site and a token.' },
    { page: 'docs/github-app.md', mark: '**Experimental:** not tried yet with a real GitHub App.' },
    { page: 'docs/codex.md', mark: '**Experimental:** not tried yet with a real model of OpenAI.' },
  ];
  /** The marks that are not in both places, and those of no part. */
  const problems = (file: (path: string) => string): string[] => {
    const lines = file('README.md').split('\n');
    const pages = readdirSync(join(root, 'docs')).filter(name => name.endsWith('.md')).map(name => `docs/${name}`);
    return [
      ...PARTS.filter(({ page, mark }) => !lines.some(line => line.includes(`](${page})`) && line.includes(mark))).map(({ page }) => `README.md does not mark ${page}`),
      ...PARTS.filter(({ page, mark }) => !file(page).includes(mark)).map(({ page }) => `${page} has no mark`),
      ...['README.md', ...pages].flatMap(path => file(path).split('\n').filter(line => line.includes('**Experimental:**') && !PARTS.some(({ page, mark }) => line.includes(mark) && (path === page || path === 'README.md'))).map(line => `${path}: ${line}`)),
    ];
  };

  test('the README and the page of each part have the same mark', () => expect(problems(path => read(path))).toEqual([]));

  test.each(PARTS.flatMap(({ page, mark }) => [['README.md', page, mark], [page, page, mark]] as const))('control: a mark that is lost in %s, of %s, is found', (from, _, mark) => {
    expect(problems(path => (path === from ? read(path).replace(mark, '') : read(path)))).toHaveLength(1);
  });

  test('control: a mark of a part that is not in the list is found', () => {
    expect(problems(path => (path === 'README.md' ? `${read(path)}\n**Experimental:** something else` : read(path)))).toEqual(['README.md: **Experimental:** something else']);
  });
});

describe('the run with every part real', () => {
  const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
  const COMMAND = /^ *WOZKA_TEST_GITHUB=github\.com\/acme\/factory-tests WOZKA_TEST_MODEL=1 WOZKA_SANDBOX_RELEASE="\$HOME\/Downloads\/draft" bun run test:real$/m;

  test('its script is there, and both docs name the command', () => {
    expect(scripts['test:real']).toBe('bun --no-env-file test --preload ./test/cleanup.ts ./real');
    expect(read('docs', 'testing.md')).toMatch(COMMAND);
    expect(read('docs', 'releasing.md')).toMatch(COMMAND);
  });

  test('it comes after the sandbox suite and before publishing', () => {
    const doc = read('docs', 'releasing.md');
    const places = ['bun run test:sandbox', 'bun run test:real', '. Publish the draft, as the latest release'].map(text => doc.indexOf(text));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  /** What starts it: its script, its folder, or its file. */
  const starts = (text: string) => /test:real|\breal\/|(?:^|\s)(?:\.\/)?real(?:\s|$)/m.test(text);

  test('no workflow of CI, no other script and no program of the repo starts it', () => {
    const files = readdirSync(join(root, '.github'), { recursive: true, encoding: 'utf8' }).filter(name => /\.ya?ml$/.test(name)).map(name => read('.github', name).replace(/^\s*#.*$/gm, ''));
    expect(files.length).toBeGreaterThan(1);
    // Comments and names of steps say "a real sbx", so only the commands count.
    const commands = files.flatMap(text => text.split('\n').filter(line => /\bbun\b|\bnpm\b|\bnpx\b/.test(line)));
    expect(commands.length).toBeGreaterThan(3);
    expect(commands.filter(starts)).toEqual([]);
    expect(files.filter(text => text.includes('test:real'))).toEqual([]);
    expect(Object.entries(scripts).filter(([, script]) => starts(script)).map(([name]) => name)).toEqual(['test:real']);
    expect(readdirSync(join(root, 'scripts')).filter(name => name.endsWith('.ts') && /test:real|\.\/real\b/.test(read('scripts', name)))).toEqual([]);
  });

  test('control: a command that starts it is found', () => {
    for (const command of ['bun run test:real', 'bun test ./real', 'bun test real/ticket.test.ts']) expect(starts(command)).toBe(true);
    for (const command of ['bun run test', 'bun test ./e2e', 'bun test ./test/real-docs.test.ts']) expect(starts(command)).toBe(false);
  });
});

test('the docs name the budget of the code, and the day on which it was measured', () => {
  const { fiveHour, weekly, runs } = DEFAULT_BUDGET;
  const said = `**The defaults come from ten real tickets, measured on 26 December 2026: ${fiveHour}%, ${weekly}% and ${runs} runs.**`;
  const [usage, configuration] = [read('docs', 'usage.md'), read('docs', 'configuration.md')];
  for (const doc of [usage, configuration]) expect(doc).toContain(said);
  // Both tables.
  expect(fiveHour).toBe(weekly);
  expect(usage).toContain(`| \`budget.five_hour\`, \`budget.weekly\` | \`${fiveHour}\` |`);
  expect(usage).toContain(`| \`budget.runs\` | \`${runs}\` |`);
  expect(configuration).toContain(`| \`budget.five_hour\`, \`budget.weekly\` | \`${fiveHour}\`, \`${weekly}\` |`);
  expect(configuration).toContain(`| \`budget.runs\` | \`${runs}\` |`);
});
