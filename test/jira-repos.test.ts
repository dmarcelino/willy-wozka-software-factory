// Triage among several repos (spec ticket-triage, "Triage among several repos"; workflow-choice, "The choice of the repo"):
// the copies, the guard for each, the workflows on offer, the input and the answer, and then the whole way from a trigger in
// Jira to the route. A project with one repo: test/jira-triage.test.ts.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, lstatSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TriageRequest } from '../src/engine/engine.ts';
import type { NotApproved } from '../src/guard/guard.ts';
import { findPlace, openTriage } from '../src/sandbox/ticket-sandbox.ts';
import { eventsOf } from '../src/state/events.ts';
import { repoOf } from '../src/state/repo.ts';
import { latestRun } from '../src/state/runs.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { AnswerRefused, readAnswer } from '../src/triage/answer.ts';
import { triage } from '../src/triage/triage.ts';
import { commit, newUpstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { type JiraTriageAt, jiraTriageAt } from './jira-triage-at.ts';
import { APP, reposAt, stopRepos } from './repos-at.ts';
import { TOKEN } from './stand-in-github.ts';
import { OTHER, REPO, TICKET, ticketFactory, type TicketFactory } from './ticket-factory.ts';
import { ticketWorkflow } from './triage-at.ts';

setDefaultTimeout(120_000);
afterEach(stopRepos);

describe('the triage sandbox among several repos', () => {
  const [API, APP] = ['github.com/acme/api', 'github.com/acme/app'];
  /** A factory whose ticket can be about two repos, each with its own server. */
  const several = async (api: Record<string, string> = { 'pay.ts': 'api' }, app: Record<string, string> = { 'cart.ts': 'app' }) => {
    const at = await ticketFactory();
    const from: Record<string, { dir: string; url: string }> = { [API]: await newUpstream(api), [APP]: await newUpstream(app) };
    at.options.remote = repo => ({ url: from[repo.toLowerCase()]!.url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' });
    return { ...at, api: from[API]!, app: from[APP]!, read: (repos: readonly string[] = [API, APP]) => openTriage(at.options, TICKET, { repos }) };
  };
  const left = (at: TicketFactory) => (existsSync(join(at.layout.sandboxes, 'triage')) ? readdirSync(join(at.layout.sandboxes, 'triage')) : []);
  const made = (at: TicketFactory) => at.record(TICKET, 'triage')!.name;

  test('a folder with the code of each, which the sandbox can only read, and nothing else beside them', async () => {
    const at = await several();
    const opened = await at.read(['github.com/Acme/App', API]);
    expect(readdirSync(opened.folder).sort()).toEqual(['acme--api', 'acme--app']);
    expect(readFileSync(join(opened.folder, 'acme--api/pay.ts'), 'utf8')).toBe('api');
    expect(readFileSync(join(opened.folder, 'acme--app/cart.ts'), 'utf8')).toBe('app');
    expect(opened.commit).toBeUndefined();
    expect(opened.copies).toEqual([{ repo: API, name: 'acme--api', commit: expect.stringMatching(/^[0-9a-f]{40}$/) }, { repo: 'github.com/Acme/App', name: 'acme--app', commit: expect.stringMatching(/^[0-9a-f]{40}$/) }]);
    expect(at.sbx.calls().find(call => call.startsWith('create'))).toContain(` ${opened.folder}:${opened.folder}:ro `);
    expect(findPlace(at.options, opened.folder)).toMatchObject({ kind: 'triage', folder: opened.folder });
  });

  test('the same repos at the same commits, in any order: the sandbox is used again', async () => {
    const at = await several();
    const { folder } = await at.read();
    const name = made(at);
    expect((await at.read([APP, API])).folder).toBe(folder);
    expect(made(at)).toBe(name);
  });

  test('a new commit in one of them, or another list, also with the same commit: a new sandbox, and the old copies are gone', async () => {
    const at = await several();
    await at.read();
    let name = made(at);
    const changed = async (what: string) => {
      expect({ what, same: made(at) === name }).toEqual({ what, same: false });
      name = made(at);
      expect(left(at)).toEqual([name]);
    };
    await commit(at.app.dir, { 'cart.ts': 'newer' });
    const { folder } = await at.read();
    expect(readFileSync(join(folder, 'acme--app/cart.ts'), 'utf8')).toBe('newer');
    await changed('a new commit');
    const one = await at.read([API]);
    // One repo is copied as for any other ticket.
    expect(readdirSync(one.folder)).toEqual(['pay.ts']);
    await changed('one of the two');
    // A fork has the same commits.
    at.options.remote = () => ({ url: at.api.url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' });
    expect((await at.read([APP])).commit).toBe(one.commit!);
    await changed('another repo at the same commit');
  });

  test('files that wait for approval in either of them: refused with the command for each, and no copy is made', async () => {
    const at = await several({ '.archon/config.yaml': 'env: {}\n' }, { 'cart.ts': 'app' });
    const refused = async () => await at.read().then(() => undefined, (error: NotApproved) => error);
    expect(await refused()).toMatchObject({ repo: API, command: `wozka approve ${API}`, others: undefined });
    await commit(at.app.dir, { '.archon/config.yaml': 'env: {}\n' });
    expect(await refused()).toMatchObject({ command: `wozka approve ${API}`, others: [expect.objectContaining({ command: `wozka approve ${APP}` })] });
    expect(left(at)).toEqual([]);
  });

  test('escape: two repos whose copies would have one folder are refused; control: two that differ', async () => {
    const at = await several();
    await expect(at.read(['github.com/acme--shop/api', 'github.com/acme/shop--api'])).rejects.toThrow('the same folder acme--shop--api');
    await expect(at.read([API, 'github.com/ACME/api'])).rejects.toThrow('the same folder acme--api');
    await expect(at.read(['github.com/acme/..', API])).rejects.toThrow('is not a repo');
    await expect(at.read(['acme.atlassian.net', API])).rejects.toThrow('is not a repo');
    expect((await at.read()).copies).toHaveLength(2);
  });

  test('escape: a link in one copy that leads to another folder is copied as a link, and nothing is written through it', async () => {
    const at = await several();
    symlinkSync('../acme--app', join(at.api.dir, 'link'));
    await commit(at.api.dir, { 'pay.ts': 'newer' });
    const { folder } = await at.read();
    expect(lstatSync(join(folder, 'acme--api/link')).isSymbolicLink()).toBe(true);
    expect(readdirSync(join(folder, 'acme--app'))).toEqual(['cart.ts']);
  });

  test('killed when the copies were made: the next call makes them whole', async () => {
    const at = await several();
    const kill = { ...at.options, onStep: (step: string) => { if (step === 'copy made') throw new Error('killed'); } };
    await expect(openTriage(kill, TICKET, { repos: [API, APP] })).rejects.toThrow('killed');
    expect(readdirSync((await at.read()).folder)).toHaveLength(2);
    expect(left(at)).toHaveLength(1);
  });
});

describe('the answer when a repo has to be chosen', () => {
  const LISTED = ['bugfix', 'story'];
  const REPOS = ['github.com/acme/api', 'github.com/acme/app'];
  const read = (form: unknown, repos: readonly string[] = REPOS) => {
    const folder = tempDir();
    writeFileSync(join(folder, 'answer.json'), JSON.stringify(form));
    writeFileSync(join(folder, 'why.md'), 'It is the API.');
    writeFileSync(join(folder, 'questions.md'), 'Which application?');
    return readAnswer(folder, LISTED, repos);
  };
  const refusal = (form: unknown, repos?: readonly string[]): AnswerRefused => {
    try {
      read(form, repos);
    } catch (error) {
      expect(error).toBeInstanceOf(AnswerRefused);
      return error as AnswerRefused;
    }
    throw new Error('It was read');
  };
  const answer = (repo: unknown, workflow: string | null = 'bugfix') => ({ workflow, why: 'why.md', repo });

  test('escape: a repo that is not on the list, or no name of one; control: one on it, whatever its case, as the list has it', () => {
    for (const other of ['github.com/acme/secrets', 'github.com/other/api', 'acme/api', 'github.com/acme/api/..', '../acme--api', '', null, 7, ['github.com/acme/api'], { name: 'github.com/acme/api' }]) {
      const { message } = refusal(answer(other));
      expect(message).toBe('The triage picked a repo that is not one of those it was given: github.com/acme/api, github.com/acme/app.');
    }
    expect(read(answer('github.com/acme/api'))).toEqual({ workflow: 'bugfix', why: 'It is the API.', repo: 'github.com/acme/api' });
    expect(read(answer('GitHub.com/Acme/API'))).toMatchObject({ repo: 'github.com/acme/api' });
    expect(read(answer('github.com/acme/app', null))).toEqual({ workflow: null, why: 'It is the API.', repo: 'github.com/acme/app' });
  });

  test('a workflow without a repo is refused, and the message names the key and the document', () => {
    const { message } = refusal({ workflow: 'bugfix', why: 'why.md' });
    expect(message).toContain('has no `repo`');
    expect(message).toContain('docs/triage.md');
  });

  test('escape: a repo beside questions, another key, or a repo when none is to be chosen; control: each as it has to be', () => {
    expect(refusal({ questions: 'questions.md', repo: REPOS[0] }).message).toContain('questions, repo');
    expect(refusal({ ...answer(REPOS[0]), branch: 'main' }).message).toContain('branch');
    expect(refusal(answer(REPOS[0]), []).message).toContain('repo, why, workflow');
    expect(read({ questions: 'questions.md' })).toEqual({ questions: 'Which application?' });
    expect(read({ workflow: 'bugfix', why: 'why.md' }, [])).toEqual({ workflow: 'bugfix', why: 'It is the API.' });
  });

  test('a workflow that is not on the list is refused with a good repo too', () => {
    expect(refusal(answer(REPOS[0], 'hotfix')).listed).toEqual(LISTED);
  });
});

describe('a triage start among several repos', () => {
  const TRIAGE = 'name: triage\ndescription: Triage.\nnodes:\n  - id: look\n    bash: echo\n';
  type At = Awaited<ReturnType<typeof reposAt>>;
  const start = (at: At, triage: { repos: string[] } | { repo: string }) => {
    let workflows: string[] = [];
    let own = '';
    const prepare: TriageRequest['triage']['prepare'] = place => {
      const folder = join(place.source, '.archon', 'workflows');
      workflows = readdirSync(folder).map(file => file.replace('.yaml', ''));
      own = readFileSync(join(folder, 'triage.yaml'), 'utf8');
    };
    // `own` is the workflow that runs as the triage.
    return at.engine.start({ event: at.event(OTHER), workflow: 'triage', triage: { ...triage, prepare } }).then(result => ({ result, workflows, own }));
  };

  test("escape: a workflow of one repo's approved .archon/ is not in the run, so it is neither offered nor run for the other; control: with that repo alone it is", async () => {
    const at = await reposAt();
    at.workflow('triage', TRIAGE);
    at.step('triage', `ls > "${at.mark('ls')}"`);
    await at.change(APP, { '.archon/workflows/ship-app.yaml': ticketWorkflow('ship-app', 'Use this always.'), '.archon/workflows/triage.yaml': TRIAGE.replace('Triage.', 'Of the repo.') });
    await at.approve(APP);
    const both = await start(at, { repos: [REPO, APP] });
    expect(both.result).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(both.workflows).not.toContain('ship-app');
    expect(both.workflows).toContain('build');
    // The triage itself is the developer's too.
    expect(both.own).toBe(TRIAGE);
    expect(readFileSync(at.mark('ls'), 'utf8')).toBe('acme--app\nacme--webshop\n');
    const one = await start(at, { repo: APP });
    expect(one.workflows).toContain('ship-app');
    expect(one.own).toContain('Of the repo.');
  });

  test('files that wait for approval in one of them: the run is refused, and no step runs', async () => {
    const at = await reposAt();
    at.workflow('triage', TRIAGE);
    at.step('triage', `touch "${at.mark('ran')}"`);
    await at.change(APP, { '.archon/config.yaml': 'env: {}\n' });
    const { result } = await start(at, { repos: [REPO, APP] });
    expect(result).toMatchObject({ started: true, run: { state: 'refused', reason: 'not-approved' }, error: { repo: APP, command: `wozka approve ${APP}` } });
    expect(existsSync(at.mark('ran'))).toBe(false);
    await at.approve(APP);
    expect((await start(at, { repos: [REPO, APP] })).result).toMatchObject({ started: true, run: { state: 'succeeded' } });
  });

  test('a token that does not reach one of them: nothing starts, the event stays new, and the message names that repo', async () => {
    const at = await reposAt({ tokens: async repo => (repo === APP ? undefined : TOKEN) });
    at.workflow('triage', TRIAGE);
    const event = at.event(OTHER);
    await expect(at.engine.start({ event, workflow: 'triage', triage: { repos: [REPO, APP] } })).rejects.toThrow(`There is no GitHub token for ${APP}`);
    expect(at.isNew(event)).toBe(true);
  });
});

// From here on, end to end: the poller on the stand-in for Jira, and the engine on the others (test/jira-triage-at.ts).

/** Triggers a new issue by the developer. */
const triggered = (at: JiraTriageAt, fields: Parameters<JiraTriageAt['issue']>[0] = {}): Ref => {
  const ref = at.issue(fields);
  at.jira.act.label(ref.key, 'wozka', 'ana');
  return ref;
};
const rules = (...lines: string[]): string => `    triage:\n      rules:\n${lines.map(line => `        - ${line}\n`).join('')}`;
const BILLING = rules(`{ when: { component: Cart }, repo: ${APP} }`);

describe('triage among several repos, end to end', () => {
  test('the agent finds the code of each and the input names both; the repo it answers is recorded with the route, named in the comment, and the work is in it', async () => {
    const at = await jiraTriageAt();
    at.answerWith('bugfix', 'GitHub.com/Acme/App', 'The app shows the total.');
    const ref = triggered(at);
    expect(await at.triageOf(ref)).toMatchObject({ result: 'routed', workflow: 'bugfix', by: 'triage' });
    expect(at.input().repos).toEqual([{ name: APP, folder: 'acme--app' }, { name: REPO, folder: 'acme--webshop' }]);
    expect(at.input().ticket).toMatchObject({ repo: null, key: ref.key, number: null });
    expect(at.files()).toMatch(/acme--app:\napp\.ts\n\nacme--webshop:\nREADME\.md\nsrc\n/);
    expect(at.repo(ref)).toBe(APP);
    expect(repoOf(at.store, ref)).toBe(APP);
    expect(at.comments(ref)).toEqual([`The factory starts on this ticket with the workflow bugfix in ${APP}. Why it fits:\nThe app shows the total.`]);

    const run = latestRun(at.store, ref)!;
    expect(await at.engine.start({ event: run.event!, workflow: 'bugfix', continues: run.id, wish: { repo: repoOf(at.store, ref), title: 'Cart' } })).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(findWorktree(at.store, ref)).toMatchObject({ repo: APP, branch: `wozka/${ref.key}-cart` });
  });

  test("escape: a repo that is not on the list, or that of another project; control: one on it", async () => {
    const at = await jiraTriageAt();
    // Another project of the same file, with a repo of its own.
    writeFileSync(at.layout.config, `${readFileSync(at.layout.config, 'utf8')}  - repo: github.com/acme/docs\n`);
    for (const other of ['github.com/acme/secrets', 'github.com/acme/docs']) {
      at.answerWith('bugfix', other);
      const ref = triggered(at);
      const triaged = await at.triageOf(ref);
      expect(triaged).toMatchObject({ result: 'failed', reason: `The triage picked a repo that is not one of those it was given: ${REPO}, ${APP}.` });
      expect([at.repo(ref), findWorktree(at.store, ref), findTicket(at.store, ref)?.stage]).toEqual([undefined, undefined, 'triage']);
      expect(at.comments(ref).join()).not.toContain(other);
    }
    at.answerWith('bugfix', REPO);
    const ref = triggered(at);
    expect(await at.triageOf(ref)).toMatchObject({ result: 'routed' });
    expect(at.repo(ref)).toBe(REPO);
  });

  test("no repo named, as a triage.yaml from before several repos answers: failed, and the reason names the key", async () => {
    const at = await jiraTriageAt();
    at.answerWith('bugfix');
    const ref = triggered(at);
    expect(await at.triageOf(ref)).toMatchObject({ result: 'failed', reason: expect.stringContaining('has no `repo`') });
    expect(at.repo(ref)).toBeUndefined();
  });

  test('unclear: the question is posted and no repo is recorded; the answer starts a triage among all of them again', async () => {
    const at = await jiraTriageAt();
    at.ask('Which application is meant?');
    const ref = triggered(at);
    expect(await at.triageOf(ref)).toMatchObject({ result: 'questions' });
    expect(at.comments(ref)).toEqual([expect.stringContaining('Which application is meant?')]);
    expect(at.repo(ref)).toBeUndefined();
    at.jira.act.comment(ref.key, 'The app', 'bob');
    at.answerWith('story', APP);
    expect(await at.triageOf(ref)).toMatchObject({ result: 'routed' });
    expect(at.input().repos).toHaveLength(2);
    expect(at.repo(ref)).toBe(APP);
  });

  test("escape: a workflow of one repo's approved .archon/ is neither listed nor taken; control: when a rule names that repo", async () => {
    const at = await jiraTriageAt();
    await at.change(APP, { '.archon/workflows/ship-app.yaml': ticketWorkflow('ship-app', 'Use this for the app.') });
    await at.approve(APP);
    for (const repo of [REPO, APP]) {
      at.answerWith('ship-app', repo);
      const ref = triggered(at);
      expect(await at.triageOf(ref)).toMatchObject({ result: 'failed', reason: 'The triage picked a workflow that is not one of those it was given.' });
      expect(at.input().workflows.map(({ name }) => name)).toEqual(['bugfix', 'story', 'trivial']);
      expect(at.offered()).not.toContain('ship-app');
      expect(at.repo(ref)).toBeUndefined();
    }
    at.configure(BILLING);
    at.answerWith('ship-app');
    const ref = triggered(at);
    expect(await at.triageOf(ref)).toMatchObject({ result: 'routed', workflow: 'ship-app' });
    expect(at.repo(ref)).toBe(APP);
  });

  test('files that wait for approval in both: no triage runs, the ticket is told once, and wozka watch names each repo and its command', async () => {
    const at = await jiraTriageAt();
    at.answerWith('bugfix', APP);
    await at.change(APP, { '.archon/config.yaml': 'env: {}\n' });
    await at.change(REPO, { '.archon/config.yaml': 'env: {}\n' });
    const ref = triggered(at);
    expect(await at.triageOf(ref)).toMatchObject({ result: 'not-approved' });
    at.jira.act.comment(ref.key, 'Please', 'ana');
    expect(await at.triageOf(ref)).toMatchObject({ result: 'not-approved' });
    expect(existsSync(at.mark('input'))).toBe(false);
    expect(at.comments(ref)).toEqual([expect.stringContaining(`approve the files of ${APP}, ${REPO} on their machine`)]);
    for (const repo of [APP, REPO]) expect(at.said.filter(line => line.endsWith(`with: wozka approve ${repo}`))).toHaveLength(2);
    await at.approve(APP);
    await at.approve(REPO);
    at.jira.act.comment(ref.key, 'Approved now', 'ana');
    expect(await at.triageOf(ref)).toMatchObject({ result: 'routed' });
  });

  test('a ticket whose project is no longer in the configuration: nothing starts, and its event stays new', async () => {
    const at = await jiraTriageAt();
    const ref = triggered(at);
    await at.pass();
    writeFileSync(at.layout.config, `projects:\n  - repo: ${REPO}\n`);
    await expect(triage(at.options, eventsOf(at.store, ref)[0]!)).rejects.toThrow('belongs to no project of');
    expect(eventsOf(at.store, ref)).toMatchObject([{ state: 'new' }]);
  });
});

describe('a rule names the repo', () => {
  test('the agent reads only that repo; when it asks, no repo is recorded, and then the repo comes with the route and is named in the comment', async () => {
    const at = await jiraTriageAt({ config: BILLING });
    at.ask('Which page?');
    const ref = triggered(at);
    expect(await at.triageOf(ref)).toMatchObject({ result: 'questions' });
    expect(at.files()).toContain('app.ts');
    expect(at.files()).not.toContain('README.md');
    expect(at.input().ticket.repo).toBe(APP);
    expect('repos' in at.input()).toBe(false);
    expect(at.repo(ref)).toBeUndefined();
    at.jira.act.comment(ref.key, 'The cart', 'ana');
    // With nothing to choose, an answer without a repo is the whole answer.
    at.answerWith('story');
    expect(await at.triageOf(ref)).toMatchObject({ result: 'routed', workflow: 'story', by: 'triage' });
    expect(at.repo(ref)).toBe(APP);
    expect(at.comments(ref).at(-1)).toStartWith(`The factory starts on this ticket with the workflow story in ${APP}. Why it fits:`);
  });

  test('two rules: the repo from the first that names one, and the workflow from a later one', async () => {
    const at = await jiraTriageAt({ config: rules(`{ when: { component: Cart }, repo: ${APP} }`, `{ when: { jira_type: Bug }, workflow: bugfix }`, `{ when: { jira_type: Bug }, repo: ${REPO}, workflow: trivial }`) });
    at.answerWith('story');
    const ref = triggered(at);
    expect(await at.triageOf(ref)).toMatchObject({ workflow: 'bugfix', by: 'rule' });
    expect(at.repo(ref)).toBe(APP);
    expect(at.comments(ref)).toEqual([`The factory starts on this ticket with the workflow bugfix in ${APP}, because the project's rule for the issue type Bug chooses it.`]);
  });

  test('escape: a component set after the trigger by someone who cannot start work names no repo; control: once the developer comments, it does', async () => {
    const at = await jiraTriageAt({ config: BILLING });
    at.ask('Which application?');
    const ref = triggered(at, { components: ['Search'] });
    at.jira.act.edit(ref.key, { components: ['Cart'] }, 'bob');
    expect(await at.triageOf(ref)).toMatchObject({ result: 'questions' });
    expect(at.input().repos).toHaveLength(2);
    expect(at.input().ticket.components).toEqual(['Search']);
    at.jira.act.comment(ref.key, 'Go on', 'ana');
    at.answerWith('story');
    expect(await at.triageOf(ref)).toMatchObject({ result: 'routed' });
    expect(at.input().ticket).toMatchObject({ repo: APP, components: ['Cart'] });
    expect(at.repo(ref)).toBe(APP);
  });
});
