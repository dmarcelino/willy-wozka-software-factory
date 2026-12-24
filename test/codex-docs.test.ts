// docs/codex.md against the code: its example passes the check of a workflow, and its commands, messages and version are the factory's.
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import PINS from '../pins.json';
import { BUILT_IN } from '../src/engine/built-in.ts';
import { checkWorkflow, writeSource } from '../src/engine/workflows.ts';
import { layoutOf } from '../src/layout.ts';
import { tempDir } from './helpers.ts';

const root = join(import.meta.dir, '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');
const doc = read('docs', 'codex.md');
const example = /^```yaml\n([\s\S]*?)^```$/m.exec(doc)![1]!;

interface Step { id: string; depends_on?: string[]; provider?: string }
const stepsOf = (text: string) => (Bun.YAML.parse(text) as { nodes: Step[] }).nodes;

/** The check of the page's example as the developer's own `story-build`, after `change`. */
function check(change = (text: string) => text) {
  const layout = layoutOf(tempDir());
  mkdirSync(layout.workflows, { recursive: true });
  writeFileSync(join(layout.workflows, 'story-build.yaml'), change(example));
  const run = join(layout.runs, '1');
  expect(writeSource(layout, run)).toEqual([]);
  return checkWorkflow(run, 'story-build');
}

test('the example passes the check, with both agents. Control: with a key that Codex ignores it does not', () => {
  const { agents, codexStep } = check();
  expect([...agents].sort()).toEqual(['claude', 'codex']);
  expect(codexStep).toBe('the step second-review of the workflow story-build');
  expect(() => check(text => text.replace('    provider: codex\n', '    provider: codex\n    denied_tools: [Write]\n'))).toThrow('which Codex would not follow');
});

test("the example is the factory's own story-build with two more steps", () => {
  const added = ['second-review', 'fix'];
  const steps = stepsOf(example);
  expect(steps.filter(({ id }) => added.includes(id)).map(({ id, provider, depends_on }) => [id, provider, depends_on])).toEqual([['second-review', 'codex', ['update']], ['fix', 'claude', ['second-review']]]);
  const rest = steps.filter(({ id }) => !added.includes(id)).map(step => (step.id === 'review' ? { ...step, depends_on: ['update'] } : step));
  expect(rest).toEqual(stepsOf(BUILT_IN.workflows['story-build.yaml']!));
});

test('the messages in its table are in the code, and so are its commands', () => {
  const plain = (text: string) => text.replaceAll('\\`', '').replaceAll('`', '');
  const code = plain(['src/engine/archon-engine.ts', 'src/engine/workflows.ts', 'src/sandbox/sbx-driver.ts', 'src/sandbox/codex-talk.ts', 'src/sandbox/codex-step.ts'].map(path => read(path)).join('\n'));
  const table = /\| It says \| Do \|\n\|---\|---\|\n([\s\S]*?)\n\n/.exec(doc)![1]!;
  const messages = [...table.matchAll(/^\| `([^`]+)` \|/gm)].map(([, message]) => message!);
  expect(messages).toHaveLength(9);
  expect(messages.filter(message => !code.includes(message))).toEqual([]);
  for (const command of ['sbx secret set openai --oauth', 'sbx secret rm openai', 'wozka config set codex chatgpt']) {
    expect(doc).toContain(command);
    expect(code).toContain(command);
  }
});

test('it names the version that is installed', () => {
  expect([...new Set(doc.match(/\b0\.\d+\.\d+\b/g))]).toEqual([PINS.codex.version]);
});

test('the README and the configuration link to it', () => {
  expect(read('README.md')).toContain('(docs/codex.md)');
  expect(read('docs', 'configuration.md')).toContain('(codex.md)');
});

test('its links, and those to it, lead to a heading that is there', () => {
  const anchors = (text: string) => [...text.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/^#+ (.+)$/gm)].map(([, title]) => title!.toLowerCase().replace(/[^\w\s-]/g, '').replaceAll(' ', '-'));
  const missing: string[] = [];
  for (const page of ['codex.md', 'sandboxes.md', 'usage.md']) {
    for (const [, file, anchor] of read('docs', page).matchAll(/\]\(([\w-]+\.md)?#([\w-]+)\)/g)) {
      if (!anchors(read('docs', file ?? page)).includes(anchor!)) missing.push(`${page}: ${file ?? ''}#${anchor}`);
    }
  }
  expect(missing).toEqual([]);
});
