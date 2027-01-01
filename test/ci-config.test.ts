// What `wozka config` and `wozka requests confirm` say of the CI of a repo that a change adds, before they ask: the spec
// ci-secrets, "Said when a repo is added". In a terminal, with the stand-in for GitHub as the repo that is added.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ConfigChange, lookAtCi } from '../src/control/config-change.ts';
import { askConfig } from '../src/control/requests.ts';
import { mcpSource } from '../src/control/source.ts';
import { readMachineConfig, reposIn } from '../src/config/machine.ts';
import { assertFineGrained } from '../src/github/token.ts';
import { layoutOf } from '../src/layout.ts';
import { GATE, put, workflow } from './ci-at.ts';
import { tempDir } from './helpers.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';
import { inTerminal } from './terminal.ts';

setDefaultTimeout(60_000);

const [SHOP, API] = ['github.com/acme/webshop', 'github.com/acme/api'];
const JIRA = 'jira: { acme.atlassian.net: { email: ana@acme.example } }\n';
const TRACKER = 'tracker: { jira: acme.atlassian.net, project: PLAT }';
const QUESTION = 'Do you want this change?';

let open: StandInGitHub[] = [];
afterEach(async () => {
  await Promise.all(open.map(one => one.stop()));
  open = [];
});

async function factory(config: string) {
  const gitHub = await standInGitHub({ repo: API });
  open.push(gitHub);
  await put(gitHub, { '.github/workflows/test.yml': workflow() });
  const layout = layoutOf(tempDir());
  writeFileSync(layout.releases, '');
  writeFileSync(layout.config, config, { mode: 0o600 });
  const env = { PATH: '/usr/bin:/bin', HOME: layout.home, WOZKA_HOME: layout.home, WOZKA_TEST_GITHUB: gitHub.address };
  /** Runs it in a terminal until the question, answers, and gives what was shown before the question, on one line. */
  const asked = async (main: string, args: string[], answer = 'yes') => {
    const run = inTerminal([process.execPath, '--no-env-file', join(import.meta.dir, main), ...args], '/', env);
    await run.until(QUESTION);
    const shown = run.text().split(QUESTION)[0]!.replace(/\s+/g, ' ');
    run.type(answer);
    return { shown, code: (await run.ended).code };
  };
  return { gitHub, layout, asked, content: () => readFileSync(layout.config, 'utf8'), repos: () => readMachineConfig(layout.config).projects.flatMap(reposIn) };
}
/** Without its spaces: the terminal breaks a long line inside a word. */
const tight = (text: string) => text.replaceAll(' ', '');
const found = (project = API) =>
  `No run starts in ${API}: its CI would give secrets to code that an agent wrote, before anybody read it. In test.yml: the job e2e gets secrets. Add a gate to the job (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_secrets accepted --project ${project}`;

describe('a change that adds a repo', () => {
  test.each<[string, string, string[], string]>([
    ['projects', `projects: [{ repo: ${SHOP} }]\n`, ['add', 'projects', `{ repo: ${API} }`], API],
    ['repo', `projects: [{ repo: ${SHOP} }]\n`, ['set', 'repo', API], API],
    ['repos', `${JIRA}projects: [{ repos: [${SHOP}], ${TRACKER} }]\n`, ['add', 'repos', API], API],
    ['submodules', `projects: [{ repo: ${SHOP} }]\n`, ['add', 'submodules', API], SHOP],
  ])('%s: the job and the two ways out are named before the question, and on yes it is added', async (_, config, args, project) => {
    const at = await factory(config);
    const { shown, code } = await at.asked('config-main.ts', ['config', ...args]);
    expect(tight(shown)).toContain(tight(found(project)));
    expect(code).toBe(0);
    expect(at.repos()).toContain(API);
  });

  test('a confirmed request says the same', async () => {
    const at = await factory(`projects: [{ repo: ${SHOP} }]\n`);
    const change: ConfigChange = { action: 'add', key: 'projects', value: `{ repo: ${API} }` };
    const { id } = (await askConfig(at.layout, change, mcpSource('claude-code')))!;
    const { shown, code } = await at.asked('requests-main.ts', ['requests', 'confirm', id]);
    expect([tight(shown).includes(tight(found())), code, at.repos().includes(API)]).toEqual([true, 0, true]);
  });

  test('with a gate, with the risk accepted in the same change, and with another CI system', async () => {
    const at = await factory(`projects: [{ repo: ${SHOP} }]\n`);
    const before = at.content();
    const accepted = await at.asked('config-main.ts', ['config', 'add', 'projects', `{ repo: ${API}, ci_secrets: accepted }`], 'no');
    expect(accepted.shown).toContain(`${API}: you accepted that its CI gives secrets to code nobody read. In test.yml: the job e2e gets secrets.`);
    await put(at.gitHub, { '.github/workflows/test.yml': workflow({ more: GATE }), Jenkinsfile: 'x' });
    const gated = await at.asked('config-main.ts', ['config', 'add', 'projects', `{ repo: ${API} }`], 'no');
    expect(gated.shown).toContain(`${API}: the check found no job in its CI that gives secrets, a token that can write or a runner of the repo's own to code that nobody read.`);
    expect(gated.shown).toContain('which secrets Jenkinsfile gives');
    expect(at.content()).toBe(before);
  });

  test('a repo that cannot be read: it says so, and that wozka watch checks it, and adds it', async () => {
    const at = await factory(`projects: [{ repo: ${SHOP} }]\n`);
    at.gitHub.intercept = () => new Response('{"message":"Bad credentials"}', { status: 401 });
    const { shown, code } = await at.asked('config-main.ts', ['config', 'add', 'projects', `{ repo: ${API} }`]);
    expect(shown).toContain(`${API}: what its CI gives to code that nobody read was not checked. \`wozka watch\` checks it at its start.`);
    expect([code, at.repos()]).toEqual([0, [SHOP, API]]);
  });

  test('a submodule that tickets only read: what was found, that it keeps no run from starting, and no way out that is not needed', async () => {
    const at = await factory(`projects: [{ repo: ${SHOP}, submodules: [${API}] }]\n`);
    const [superproject, tokens] = [{ visibility: 'private', status: 200 }, new Set([SHOP, API])];
    at.gitHub.intercept = request => {
      const { pathname } = new URL(request.url);
      if (!pathname.includes('/repos/acme/webshop')) return undefined;
      return pathname.endsWith('/webshop') ? Response.json({ visibility: superproject.visibility }, { status: superproject.status }) : new Response('{}', { status: 404 });
    };
    const said = async () => (await lookAtCi({ addedRepos: [API], config: readMachineConfig(at.layout.config) }, { layout: at.layout, address: at.gitHub.address, tokens: async repo => (tokens.has(repo) ? TOKEN : undefined) })).join('\n');
    // Control: both private, so tickets push there.
    expect(await said()).toBe(found(SHOP));
    at.gitHub.isPublic = true;
    expect(await said()).toBe(`${API}: its CI would give secrets to code that nobody read. In test.yml: the job e2e gets secrets. That keeps no run from starting: tickets of ${SHOP} only read this repo, because it is public and ${SHOP} is not.`);
    superproject.visibility = 'public';
    expect(await said()).toBe(found(SHOP));
    // Without an answer for the superproject, which of the two it is cannot be told.
    superproject.status = 500;
    expect(await said()).toContain(`${API}: what its CI gives to code that nobody read was not checked. \`wozka watch\` checks it at its start.`);
    tokens.delete(API);
    expect(await said()).toBe(`${API}: what its CI gives to code that nobody read was not checked. It has no token, so nothing is pushed there. Once it has one and tickets can change it, \`wozka watch\` checks it at its start.`);
  });

  test('a submodule whose token cannot be used: it says so, as for a repo of its own, and adds it', async () => {
    const at = await factory(`projects: [{ repo: ${SHOP}, submodules: [${API}] }]\n`);
    const config = readMachineConfig(at.layout.config);
    const own = { ...config, projects: config.projects.map(project => ({ ...project, repos: [API], submodules: [] })) };
    const tokens = async (repo: string): Promise<string | undefined> => {
      assertFineGrained(repo, 'ghp_classic');
      return undefined;
    };
    const said = async (of: typeof config) => await lookAtCi({ addedRepos: [API], config: of }, { layout: at.layout, address: at.gitHub.address, tokens });
    const lines = await said(config);
    expect(lines).toEqual([expect.stringContaining(`${API}: what its CI gives to code that nobody read was not checked. \`wozka watch\` checks it at its start. The GitHub token for ${API} is not a fine-grained one`)]);
    expect(lines).toEqual(await said(own));
    expect(at.gitHub.requests).toEqual([]);
  });

  test('control: a change that adds none asks GitHub nothing', async () => {
    const at = await factory(`projects: [{ repo: ${API} }]\n`);
    const { shown } = await at.asked('config-main.ts', ['config', 'set', 'parallel', '3']);
    expect([shown.includes('its CI'), at.gitHub.requests]).toEqual([false, []]);
  });
});
