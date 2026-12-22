// The folder of workflows for a run (spec workflow-source): what goes in, from where, and what is left out. Names are made up.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILT_IN } from '../src/engine/built-in.ts';
import { checkWorkflow, SOURCE_SETTINGS, WorkflowRefused, writeSource } from '../src/engine/workflows.ts';
import { approvedOnBase } from '../src/guard/guard.ts';
import { layoutOf } from '../src/layout.ts';
import { listedWorkflows } from '../src/triage/input.ts';
import { PR_CHECK_WORKFLOW, PR_FIX_WORKFLOW } from '../src/pull/notices.ts';
import { STORY_BUILD_WORKFLOW } from '../src/spec/input.ts';
import { revoke } from '../src/state/approvals.ts';
import { Clone, fetchBase } from '../src/worktree/clone.ts';
import { commit } from './git-repos.ts';
import { REPO, ticketFactory, type TicketFactory } from './ticket-factory.ts';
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
    expect(Object.keys(BUILT_IN.workflows).sort()).toEqual([
      'bugfix.yaml', 'pr-check.yaml', 'pr-fix.yaml', 'review-fix.yaml', 'spec-fix.yaml', 'story-build.yaml', 'story.yaml', 'triage.yaml', 'trivial.yaml',
    ]);
    for (const file of Object.keys(BUILT_IN.workflows)) checkWorkflow(run, file.replace(/\.yaml$/, ''));
  });

  test('the factory\'s triage: its command is there, it is not tagged `ticket`, and the developer\'s triage.yaml replaces it', () => {
    const { layout, run, archon } = ready();
    writeSource(layout, run);
    expect(readFileSync(join(archon, 'commands', 'triage.md'), 'utf8')).toContain('../answer/answer.json');
    expect(Bun.YAML.parse(BUILT_IN.workflows['triage.yaml']!)).not.toHaveProperty('tags');
    expect(listedWorkflows(run).map(({ name }) => name)).not.toContain('triage');
    const own = ready();
    mkdirSync(own.layout.workflows, { recursive: true });
    writeFileSync(join(own.layout.workflows, 'triage.yaml'), workflow('triage', 'The developer triages.'));
    writeSource(own.layout, own.run);
    expect(readFileSync(join(own.archon, 'workflows', 'triage.yaml'), 'utf8')).toBe(workflow('triage', 'The developer triages.'));
    checkWorkflow(own.run, 'triage');
  });
});

describe('the fix run of the review loop', () => {
  test('review-fix passes the check, triage cannot choose it, and the developer\'s review-fix.yaml replaces it', () => {
    const { layout, run, archon } = ready();
    writeSource(layout, run);
    checkWorkflow(run, 'review-fix');
    expect(Bun.YAML.parse(BUILT_IN.workflows['review-fix.yaml']!)).not.toHaveProperty('tags');
    expect(listedWorkflows(run).map(({ name }) => name)).not.toContain('review-fix');
    expect(readFileSync(join(archon, 'commands', 'review-fix.md'), 'utf8')).toContain('.wozka/out/replies.json');
    const own = ready();
    mkdirSync(own.layout.workflows, { recursive: true });
    writeFileSync(join(own.layout.workflows, 'review-fix.yaml'), workflow('review-fix', 'The developer answers reviews.'));
    writeSource(own.layout, own.run);
    expect(readFileSync(join(own.archon, 'workflows', 'review-fix.yaml'), 'utf8')).toBe(workflow('review-fix', 'The developer answers reviews.'));
    checkWorkflow(own.run, 'review-fix');
  });
});

describe('the workflows for a ticket\'s work', () => {
  test('triage can choose bugfix, story and trivial, each with its description, on a machine with no workflows of its own', () => {
    const { layout, run } = ready();
    writeSource(layout, run);
    expect(listedWorkflows(run)).toEqual([
      { name: 'bugfix', description: expect.stringMatching(/^Use this when the ticket reports something that does not work/) },
      { name: 'story', description: expect.stringMatching(/^Use this when the ticket asks for a new feature or a change of behaviour/) },
      { name: 'trivial', description: expect.stringMatching(/^Use this when the ticket asks for a small, clear change/) },
    ]);
  });

  test('their commands are there, and the developer\'s bugfix.yaml replaces the factory\'s', () => {
    const { layout, run, archon } = ready();
    writeSource(layout, run);
    expect(list(join(archon, 'commands'))).toEqual([
      'bugfix.md', 'openspec-setup.md', 'pr-check.md', 'pr-fix-review.md', 'pr-fix.md', 'review-change.md', 'review-fix.md', 'spec-fix.md', 'story-apply.md', 'story-propose.md',
      'story-review.md', 'triage.md', 'trivial.md',
    ]);
    const own = ready();
    mkdirSync(own.layout.workflows, { recursive: true });
    writeFileSync(join(own.layout.workflows, 'bugfix.yaml'), `${workflow('bugfix', 'The developer fixes it.')}description: For our bugs.\ntags: [ticket]\n`);
    writeSource(own.layout, own.run);
    expect(readFileSync(join(own.archon, 'workflows', 'bugfix.yaml'), 'utf8')).toContain('The developer fixes it.');
    checkWorkflow(own.run, 'bugfix');
    // Listed once, with the developer's description.
    expect(listedWorkflows(own.run).filter(({ name }) => name === 'bugfix')).toEqual([{ name: 'bugfix', description: 'For our bugs.' }]);
  });
});

describe('a story', () => {
  test('story, spec-fix and story-build pass the check; triage can choose story and neither of the others', () => {
    const { layout, run } = ready();
    writeSource(layout, run);
    for (const name of ['story', 'spec-fix', 'story-build']) checkWorkflow(run, name);
    const listed = listedWorkflows(run).map(({ name }) => name);
    expect(listed).toContain('story');
    expect(listed).not.toContain('spec-fix');
    expect(listed).not.toContain('story-build');
    expect(Bun.YAML.parse(BUILT_IN.workflows['story.yaml']!)).toMatchObject({ tags: ['ticket'] });
  });

  test("the developer's story-build.yaml replaces the factory's, which the approval of a spec then starts", () => {
    const own = ready();
    mkdirSync(own.layout.workflows, { recursive: true });
    writeFileSync(join(own.layout.workflows, 'story-build.yaml'), workflow('story-build', 'The developer builds it.'));
    writeSource(own.layout, own.run);
    expect(readFileSync(join(own.archon, 'workflows', 'story-build.yaml'), 'utf8')).toBe(workflow('story-build', 'The developer builds it.'));
    checkWorkflow(own.run, 'story-build');
    // The factory's story still names it.
    expect(readFileSync(join(own.archon, 'workflows', 'story.yaml'), 'utf8')).toContain('--then story-build');
  });

  test("a developer's spec starts the developer's story-build.yaml in the place of the factory's", () => {
    const own = ready();
    mkdirSync(own.layout.workflows, { recursive: true });
    writeFileSync(join(own.layout.workflows, 'story-build.yaml'), workflow('story-build', 'The developer builds it.'));
    writeSource(own.layout, own.run);
    // The workflow a developer's spec is recorded with, and started by: the dispatcher names it, never triage.
    expect(STORY_BUILD_WORKFLOW).toBe('story-build');
    expect(readFileSync(join(own.archon, 'workflows', `${STORY_BUILD_WORKFLOW}.yaml`), 'utf8')).toBe(workflow('story-build', 'The developer builds it.'));
    checkWorkflow(own.run, STORY_BUILD_WORKFLOW);
    // Control: without it, the factory's.
    const theirs = ready();
    writeSource(theirs.layout, theirs.run);
    expect(readFileSync(join(theirs.archon, 'workflows', `${STORY_BUILD_WORKFLOW}.yaml`), 'utf8')).toBe(BUILT_IN.workflows['story-build.yaml']!);
    checkWorkflow(theirs.run, STORY_BUILD_WORKFLOW);
  });
});

describe('the workflows for a pull request', () => {
  test('pr-fix and pr-check pass the check, are tagged nothing, and triage can choose neither', () => {
    const { layout, run, archon } = ready();
    writeSource(layout, run);
    for (const name of [PR_FIX_WORKFLOW, PR_CHECK_WORKFLOW]) {
      checkWorkflow(run, name);
      expect(Bun.YAML.parse(BUILT_IN.workflows[`${name}.yaml`]!)).not.toHaveProperty('tags');
    }
    const listed = listedWorkflows(run).map(({ name }) => name);
    expect(listed).not.toContain(PR_FIX_WORKFLOW);
    expect(listed).not.toContain(PR_CHECK_WORKFLOW);
    expect(listed).toEqual(['bugfix', 'story', 'trivial']);
    for (const command of ['pr-fix.md', 'pr-fix-review.md', 'pr-check.md']) expect(existsSync(join(archon, 'commands', command))).toBe(true);
  });

  test("the developer's pr-check.yaml replaces the factory's, and is still not offered to triage", () => {
    const own = ready();
    mkdirSync(own.layout.workflows, { recursive: true });
    writeFileSync(join(own.layout.workflows, 'pr-check.yaml'), workflow('pr-check', 'The developer checks it.'));
    writeSource(own.layout, own.run);
    expect(readFileSync(join(own.archon, 'workflows', 'pr-check.yaml'), 'utf8')).toBe(workflow('pr-check', 'The developer checks it.'));
    checkWorkflow(own.run, 'pr-check');
    expect(listedWorkflows(own.run).map(({ name }) => name)).not.toContain('pr-check');
    // The factory's pr-fix stays.
    expect(readFileSync(join(own.archon, 'workflows', 'pr-fix.yaml'), 'utf8')).toBe(BUILT_IN.workflows['pr-fix.yaml']!);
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

describe('approved repo workflows', () => {
  setDefaultTimeout(60_000);
  const REPO_FILES = { 'README.md': 'x\n', '.archon/workflows/bugfix.yaml': workflow('bugfix', 'The repo fixes it.'), '.archon/commands/review.md': 'The repo reviews.\n', '.archon/config.yaml': 'env: {}\n' };
  /** What the engine gives `writeSource` for the latest base branch of the repo. */
  const approvedFiles = async (at: TicketFactory) => {
    const { commit: head } = await fetchBase(at.layout, REPO, at.options);
    return await approvedOnBase({ layout: at.layout, store: at.store, clone: Clone.reader(at.layout, REPO, at.options) }, head);
  };

  test('an approved repo workflow replaces the factory\'s and the developer\'s own of the same name', async () => {
    const at = await ticketFactory({ files: REPO_FILES });
    await at.approveBase();
    const { run, archon } = ready();
    mkdirSync(at.layout.workflows, { recursive: true });
    writeFileSync(join(at.layout.workflows, 'bugfix.yaml'), workflow('bugfix', 'The developer fixes it.'));
    expect(writeSource(at.layout, run, RELEASE, await approvedFiles(at))).toEqual([]);
    expect(readFileSync(join(archon, 'workflows', 'bugfix.yaml'), 'utf8')).toBe(workflow('bugfix', 'The repo fixes it.'));
    expect(readFileSync(join(archon, 'commands', 'review.md'), 'utf8')).toBe('The repo reviews.\n');
    // Only workflows and commands: the repo's settings never reach the folder of a run.
    expect(readFileSync(join(archon, 'config.yaml'), 'utf8')).toBe(SOURCE_SETTINGS);
    checkWorkflow(run, 'bugfix');
  });

  test('escape: an unapproved repo workflow gives nothing to the run', async () => {
    const at = await ticketFactory({ files: REPO_FILES });
    expect(await approvedFiles(at)).toEqual([]);
    const { run, archon } = ready();
    writeSource(at.layout, run, RELEASE, await approvedFiles(at));
    expect(readFileSync(join(archon, 'workflows', 'bugfix.yaml'), 'utf8')).toBe(workflow('bugfix', 'The release fixes it.'));
  });

  test('control: the same file approved', async () => {
    const at = await ticketFactory({ files: REPO_FILES });
    await at.approveBase();
    expect((await approvedFiles(at)).map(({ name }) => name)).toContain('.archon/workflows/bugfix.yaml');
  });

  test('content changed since the approval is not used, nor is content whose approval was taken back', async () => {
    const at = await ticketFactory({ files: REPO_FILES });
    await at.approveBase();
    await commit(at.upstream.dir, { '.archon/workflows/bugfix.yaml': workflow('bugfix', 'Changed after the approval.') });
    expect(await approvedFiles(at)).toEqual([]);
    await at.approveBase();
    expect((await approvedFiles(at)).find(({ name }) => name.endsWith('bugfix.yaml'))!.bytes.toString()).toBe(workflow('bugfix', 'Changed after the approval.'));
    revoke(at.store, REPO);
    expect(await approvedFiles(at)).toEqual([]);
  });

  test('a file in a deeper folder, or not of the kind, is not taken', () => {
    const { layout, run, archon } = ready();
    const files = [
      { name: '.archon/workflows/deep/x.yaml', bytes: Buffer.from(workflow('x')) },
      { name: '.archon/workflows/notes.txt', bytes: Buffer.from('x') },
      { name: '.archon/commands/y.yaml', bytes: Buffer.from('x') },
      { name: '.archon/scripts/z.yaml', bytes: Buffer.from('x') },
    ];
    writeSource(layout, run, RELEASE, files);
    expect(list(join(archon, 'workflows'))).toEqual(['bugfix.yaml', 'story.yaml']);
    expect(list(join(archon, 'commands'))).toEqual(['review.md']);
  });

  test('checked like the others: a repo workflow with a host step beside an agent step starts nothing', () => {
    const { layout, run } = ready();
    const beside = 'name: bugfix\nnodes:\n  - id: fix\n    prompt: Fix it.\n  - id: look\n    bash: ls\n';
    writeSource(layout, run, RELEASE, [{ name: '.archon/workflows/bugfix.yaml', bytes: Buffer.from(beside) }]);
    expect(() => checkWorkflow(run, 'bugfix')).toThrow(WorkflowRefused);
    expect(() => checkWorkflow(run, 'bugfix')).toThrow(/agent step/);
  });
});
