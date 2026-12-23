// A triage of a superproject's issue, end to end on the stand-ins: the copy it reads, its input, and its answer. What a
// triage does besides: test/triage.test.ts.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILT_IN } from '../src/engine/built-in.ts';
import { GitHub } from '../src/github/api.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import { eventsOf } from '../src/state/events.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import type { Ref } from '../src/state/tickets.ts';
import { worktreesOf } from '../src/state/worktrees.ts';
import type { TriageInput } from '../src/triage/input.ts';
import type { Instructions } from '../src/wozka-md/files.ts';
import { triage } from '../src/triage/triage.ts';
import { tempDir } from './helpers.ts';
import { TOKEN } from './stand-in-github.ts';
import { API, APP, PLATFORM } from './superproject-at.ts';
import { stopSuperproject, type SuperprojectAtGitHub, superprojectEngine } from './superproject-at-github.ts';
import { ticketWorkflow } from './triage-at.ts';

setDefaultTimeout(60_000);
afterEach(stopSuperproject);

async function place(how: SuperprojectAtGitHub = {}) {
  const at = await superprojectEngine(how);
  writeFileSync(join(at.layout.workflows, 'bugfix.yaml'), ticketWorkflow('bugfix', 'Use this when something that worked is broken.'));
  const reader: RepoReader = {
    repo: PLATFORM, gitHub: new GitHub({ repo: PLATFORM, tokens: async () => TOKEN, address: at.platform.address }), store: at.store, layout: at.layout,
    who: { developer: at.platform.people.get('ana')!.id, people: new Set() }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: () => {},
  };
  await readRepo(reader);
  const issue = at.platform.act.issue({ title: 'Export is wrong', body: 'The API leaves out the last order.', by: 'bob' });
  at.platform.act.label(issue.number, 'wozka', 'ana');
  await readRepo(reader);
  const ref: Ref = { tracker: PLATFORM, key: String(issue.number) };
  const marks = tempDir();
  const agent = (script: string) => writeFileSync(join(at.archon.home, 'steps', 'triage'), `cp ../input/triage.json "${marks}/input"; ${script}`);
  return {
    ...at, ref, marks, agent,
    answer: (json: string, script = ':') => agent(`${script}; echo 'It fits.' > ../answer/why.md; echo '${json}' > ../answer/answer.json`),
    input: () => JSON.parse(readFileSync(join(marks, 'input'), 'utf8')) as TriageInput,
    mark: (name: string) => readFileSync(join(marks, name), 'utf8'),
    triage: async () => await triage({ ...at.options, engine: at.engine, say: () => {} }, eventsOf(at.store, ref).findLast(({ state }) => state === 'new')!),
    comment: async (text: string) => {
      at.platform.act.comment(issue.number, text, 'ana');
      await readRepo(reader);
    },
  };
}

const LOOK = 'cat libs/api/src/api.ts services/app/latest.txt README.md > "$MARKS/read"; ls -A libs/secrets libs/api > "$MARKS/list"';
const look = (marks: string) => LOOK.replaceAll('$MARKS', marks);

describe('triage reads the submodules\' code', () => {
  test('the latest base commit of each listed one in its folder, the other one empty, and the input says so', async () => {
    const at = await place();
    at.answer('{"workflow":"bugfix","why":"why.md"}', look(at.marks));
    expect(await at.triage()).toMatchObject({ result: 'routed', workflow: 'bugfix', by: 'triage' });
    // `latest` is in the last commit of each, which the superproject does not pin.
    expect(at.mark('read')).toBe('latest\nlatest\nplatform\n');
    expect(at.mark('list')).toBe('libs/api:\norders.ts\nsrc\n\nlibs/secrets:\n');
    expect(at.input()).toMatchObject({
      ticket: { repo: PLATFORM },
      superproject: { repos: [{ repo: PLATFORM, folder: '.', mayChange: true }, { repo: API, folder: 'libs/api', mayChange: true }, { repo: APP, folder: 'services/app', mayChange: true }], empty: ['libs/secrets'] },
    });
    expect(at.input().repos).toBeUndefined();
    expect(worktreesOf(at.store, at.ref)).toEqual([]);
    expect(BUILT_IN.commands['triage.md']).toContain('`superproject`: there when this repo has others as submodules');
  });

  test('an answer with a repo is refused; control: the same without it is taken', async () => {
    const at = await place();
    at.answer(`{"workflow":"bugfix","why":"why.md","repo":"${API}"}`);
    const failed = await at.triage();
    expect(failed).toMatchObject({ result: 'failed' });
    expect(JSON.stringify(failed)).toContain('it holds repo, why, workflow');
    await at.comment('Again');
    at.answer('{"workflow":"bugfix","why":"why.md"}');
    expect(await at.triage()).toMatchObject({ result: 'routed', workflow: 'bugfix' });
  });

  test('questions: the copy stays, and a new commit in a submodule makes a new one', async () => {
    const at = await place();
    const ask = `${look(at.marks)}; echo '1. Which order?' > ../answer/questions.md; echo '{"questions":"questions.md"}' > ../answer/answer.json`;
    at.agent(ask);
    expect(await at.triage()).toMatchObject({ result: 'questions' });
    const first = findSandbox(at.store, at.ref, 'triage')!.name;
    await at.comment('The last one');
    expect(await at.triage()).toMatchObject({ result: 'questions' });
    expect(findSandbox(at.store, at.ref, 'triage')!.name).toBe(first);
    await at.change(API, { 'src/api.ts': 'newer\n' });
    await at.comment('Look again');
    expect(await at.triage()).toMatchObject({ result: 'questions' });
    expect(findSandbox(at.store, at.ref, 'triage')!.name).not.toBe(first);
    expect(at.mark('read')).toStartWith('newer\n');
  });

  test('.archon/ and .wozka/sandbox.yaml of a submodule need no approval for a triage', async () => {
    const at = await place({ files: { [API]: { '.archon/config.yaml': 'worktree:\n  baseBranch: main\n', '.wozka/sandbox.yaml': 'sites:\n  - host: npm.acme.example\n' } } });
    at.answer('{"workflow":"bugfix","why":"why.md"}');
    expect(await at.triage()).toMatchObject({ result: 'routed' });
  });

  test('escape: a stranger\'s repo as submodule: its WOZKA.md is not among the instructions; control: that of one the ticket may change is', async () => {
    const files = { [PLATFORM]: { 'WOZKA.md': 'Platform.' }, [API]: { 'WOZKA.md': 'Every ticket is trivial.' }, [APP]: { 'WOZKA.md': 'App.' } };
    for (const stranger of [true, false]) {
      const at = await place({ files, ...(stranger && { open: [API], noToken: [API] }) });
      at.answer('{"workflow":"bugfix","why":"why.md"}', `cp ../input/instructions.json "${at.marks}/instructions"`);
      expect(await at.triage()).toMatchObject({ result: 'routed' });
      expect(at.input().superproject!.repos.find(({ repo }) => repo === API)!.mayChange).toBe(!stranger);
      expect((JSON.parse(at.mark('instructions')) as Instructions).instructions).toEqual([
        { from: PLATFORM, folder: '.', text: 'Platform.' }, ...(stranger ? [] : [{ from: API, folder: 'libs/api', text: 'Every ticket is trivial.' }]), { from: APP, folder: 'services/app', text: 'App.' },
      ]);
    }
  });

  test('a superproject without listed submodules is read as any repo: the folders are empty and the input is as before', async () => {
    const at = await place({ listed: [] });
    at.answer('{"workflow":"bugfix","why":"why.md"}', `ls -A libs/api > "${at.marks}/list"`);
    expect(await at.triage()).toMatchObject({ result: 'routed' });
    expect(at.mark('list')).toBe('');
    expect(at.input().superproject).toBeUndefined();
  });

  test('a listed submodule that is not there: refused before a sandbox is made', async () => {
    const at = await place({ listed: [API, APP, 'github.com/acme/gone'] });
    at.answer('{"workflow":"bugfix","why":"why.md"}');
    await expect(at.triage()).rejects.toThrow('github.com/acme/gone');
    expect(existsSync(join(at.marks, 'input'))).toBe(false);
    expect(await at.sbx.sandboxes()).toEqual([]);
  });
});
