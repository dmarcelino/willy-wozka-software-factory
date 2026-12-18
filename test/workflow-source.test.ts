// The folder of workflows for a run (spec workflow-source): what goes in, from where, and what is left out. Names are made up.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILT_IN } from '../src/engine/built-in.ts';
import { checkWorkflow, SOURCE_SETTINGS, WorkflowRefused, writeSource } from '../src/engine/workflows.ts';
import { layoutOf } from '../src/layout.ts';
import { tempDir } from './helpers.ts';

const workflow = (name: string, prompt = 'Fix the bug.') => `name: ${name}\nnodes:\n  - id: fix\n    prompt: ${prompt}\n`;
const RELEASE = {
  workflows: { 'bugfix.yaml': workflow('bugfix', 'The release fixes it.'), 'story.yaml': workflow('story') },
  commands: { 'review.md': 'Review the change.\n' },
};

/** A factory folder, and the folder for one run in it. */
function ready() {
  const layout = layoutOf(tempDir());
  const run = join(layout.runs, '1');
  return { layout, run, archon: join(run, '.archon') };
}

const list = (folder: string) => (existsSync(folder) ? readdirSync(folder).sort() : []);

describe('built-in and the developer\'s own', () => {
  test('the release\'s workflows and commands, and the developer\'s beside them', () => {
    const { layout, run, archon } = ready();
    mkdirSync(layout.workflows, { recursive: true });
    mkdirSync(layout.commands, { recursive: true });
    writeFileSync(join(layout.workflows, 'docs.yaml'), workflow('docs'));
    writeFileSync(join(layout.commands, 'explain.md'), 'Explain it.\n');
    expect(writeSource(layout, run, RELEASE)).toEqual([]);
    expect(list(join(archon, 'workflows'))).toEqual(['bugfix.yaml', 'docs.yaml', 'story.yaml']);
    expect(list(join(archon, 'commands'))).toEqual(['explain.md', 'review.md']);
  });

  test('the developer replaces a built-in workflow as a whole', () => {
    const { layout, run, archon } = ready();
    mkdirSync(layout.workflows, { recursive: true });
    writeFileSync(join(layout.workflows, 'bugfix.yaml'), workflow('bugfix', 'The developer fixes it.'));
    writeSource(layout, run, RELEASE);
    expect(readFileSync(join(archon, 'workflows', 'bugfix.yaml'), 'utf8')).toBe(workflow('bugfix', 'The developer fixes it.'));
    checkWorkflow(run, 'bugfix');
  });

  test('no folder of the developer: the release\'s, and nothing is reported as missing', () => {
    const { layout, run, archon } = ready();
    expect(existsSync(layout.workflows)).toBe(false);
    expect(writeSource(layout, run, RELEASE)).toEqual([]);
    expect(list(join(archon, 'workflows'))).toEqual(['bugfix.yaml', 'story.yaml']);
  });

  test('the settings that keep Archon\'s bundled workflows and commands out are in every folder', () => {
    const { layout, run, archon } = ready();
    writeSource(layout, run, { workflows: {}, commands: {} });
    expect(readFileSync(join(archon, 'config.yaml'), 'utf8')).toBe(SOURCE_SETTINGS);
    expect(Bun.YAML.parse(SOURCE_SETTINGS)).toEqual({ defaults: { loadDefaultWorkflows: false, loadDefaultCommands: false } });
  });

  test('only the developer can read what is written', () => {
    const { layout, run, archon } = ready();
    writeSource(layout, run, RELEASE);
    expect(statSync(join(archon, 'workflows')).mode & 0o077).toBe(0);
    expect(statSync(join(archon, 'workflows', 'bugfix.yaml')).mode & 0o077).toBe(0);
    expect(statSync(join(archon, 'config.yaml')).mode & 0o077).toBe(0);
  });

  test('every workflow the factory comes with passes the check', () => {
    const { layout, run } = ready();
    writeSource(layout, run);
    for (const file of Object.keys(BUILT_IN.workflows)) checkWorkflow(run, file.replace(/\.yaml$/, ''));
  });
});

describe('what is left out', () => {
  test('a file that is not *.yaml, a folder, and a file whose name is not plain are left out and named', () => {
    const { layout, run, archon } = ready();
    mkdirSync(join(layout.workflows, 'old'), { recursive: true });
    writeFileSync(join(layout.workflows, 'notes.txt'), 'Ideas.\n');
    writeFileSync(join(layout.workflows, 'build.yml'), workflow('build'));
    writeFileSync(join(layout.workflows, '-x.yaml'), workflow('-x'));
    writeFileSync(join(layout.workflows, '.DS_Store'), '');
    const left = writeSource(layout, run, RELEASE);
    expect(left).toHaveLength(4);
    for (const name of ['notes.txt', 'build.yml', '-x.yaml', 'old']) expect(left.some(line => line.includes(name))).toBe(true);
    expect(list(join(archon, 'workflows'))).toEqual(['bugfix.yaml', 'story.yaml']);
  });

  test('a command that is not *.md is left out', () => {
    const { layout, run, archon } = ready();
    mkdirSync(layout.commands, { recursive: true });
    writeFileSync(join(layout.commands, 'review.txt'), 'Review it.\n');
    expect(writeSource(layout, run, RELEASE)).toEqual([expect.stringContaining('review.txt')]);
    expect(list(join(archon, 'commands'))).toEqual(['review.md']);
  });

  test('a link is refused, and nothing it points at is read', () => {
    const { layout, run } = ready();
    mkdirSync(layout.workflows, { recursive: true });
    const secret = join(tempDir(), 'secret.yaml');
    writeFileSync(secret, workflow('secret'));
    symlinkSync(secret, join(layout.workflows, 'build.yaml'));
    expect(() => writeSource(layout, run, RELEASE)).toThrow(WorkflowRefused);
    expect(() => writeSource(layout, run, RELEASE)).toThrow('is a link');
    expect(existsSync(join(run, '.archon', 'workflows', 'build.yaml'))).toBe(false);
  });
});

describe('fixed for the run', () => {
  test('a change to the developer\'s folder after the start does not reach the run\'s folder', () => {
    const { layout, run, archon } = ready();
    mkdirSync(layout.workflows, { recursive: true });
    writeFileSync(join(layout.workflows, 'build.yaml'), workflow('build', 'As it was at the start.'));
    writeSource(layout, run, RELEASE);
    writeFileSync(join(layout.workflows, 'build.yaml'), workflow('build', 'Changed during the run.'));
    writeFileSync(join(layout.workflows, 'later.yaml'), workflow('later'));
    expect(readFileSync(join(archon, 'workflows', 'build.yaml'), 'utf8')).toBe(workflow('build', 'As it was at the start.'));
    expect(existsSync(join(archon, 'workflows', 'later.yaml'))).toBe(false);
  });
});
