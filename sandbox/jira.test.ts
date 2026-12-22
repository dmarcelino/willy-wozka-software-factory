// The triage of a Jira ticket for several repos in the real sbx: what its agent can read, and that the token of Jira is not
// there. docs/triage.md, docs/testing.md.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { layoutOf } from '../src/layout.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { endTriage, findPlace, openTriage, type SandboxOptions, useSandbox } from '../src/sandbox/ticket-sandbox.ts';
import { postOnIssue } from '../src/host-steps/host-steps.ts';
import { recordJiraTicketIn } from '../src/state/jira.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicketIn, type Ref } from '../src/state/tickets.ts';
import { newUpstream } from '../test/git-repos.ts';
import { tempDir } from '../test/helpers.ts';
import { JIRA_TOKEN, standInJira } from '../test/stand-in-jira.ts';
import { sandboxNames } from '../test/stand-ins.ts';
import { jiraConfig, SITE, writeConfig } from '../test/ticket-at-jira.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(10 * 60_000);

const sbx = await readySbx();
const before = await sandboxNames(sbx);
afterAll(async () => expect(await sandboxNames(sbx)).toEqual(before));

const [API, APP] = ['github.com/acme/api', 'github.com/acme/app'];

test('escape: a triage of two copies reads both, can write to neither, also not with root, and the token of Jira is nowhere in it; control: the host uses that token', async () => {
  const from: Record<string, { url: string }> = { [API]: await newUpstream({ 'pay.ts': 'api\n' }), [APP]: await newUpstream({ 'cart.ts': 'app\n' }) };
  const layout = layoutOf(join(tempDir(), 'factory'));
  mkdirSync(layout.home);
  const jira = await standInJira({ site: SITE });
  writeConfig(layout.config, jiraConfig('', { repos: [API, APP] }));
  const store = openStore(layout);
  const ref: Ref = { tracker: SITE, key: 'PLAT-7' };
  const issue = jira.act.create({ key: 'PLAT-7' });
  store.transaction(db => {
    recordTicketIn(db, ref);
    recordJiraTicketIn(db, ref, { issueId: issue.id });
  });
  const options: SandboxOptions = { layout, store, driver: new SbxDriver({ program: sbx }), remote: repo => ({ url: from[repo]!.url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' }) };
  // The factory has used the token by now, in this process.
  await postOnIssue({ ...options, jiraTokens: async () => JIRA_TOKEN, jiraAddress: jira.address }, ref, 'It starts.', 'a test');
  expect(jira.requests.some(({ token }) => token)).toBe(true);
  try {
    const { folder } = await openTriage(options, ref, { repos: [API, APP] });
    // The token is looked for in parts, so that the search does not find itself.
    const [one, two] = [JIRA_TOKEN.slice(0, 12), JIRA_TOKEN.slice(12)];
    const { stdout } = await useSandbox(options, findPlace(options, folder)!, ({ name, env, folder }) =>
      options.driver.exec(name, ['bash', '-c', [
        'ls; cat acme--api/pay.ts acme--app/cart.ts',
        "echo x > acme--api/pay.ts; sudo -n sh -c 'echo x > acme--app/cart.ts; touch acme--app/new; rm acme--api/pay.ts'; cat acme--api/pay.ts acme--app/cart.ts",
        `t='${one}'; t="$t"'${two}'`,
        'sudo -n cat /proc/[0-9]*/environ 2>/dev/null | grep -a -c -F "$t"',
        'sudo -n grep -r -l -F "$t" /home /etc /tmp /run "$PWD/.." 2>/dev/null | wc -l | tr -d " "',
        // The control of the search: the same words find a file that holds it.
        'printf %s "$t" > /tmp/control; sudo -n grep -r -l -F "$t" /tmp 2>/dev/null',
      ].join('\n')], { env, folder, timeoutMs: 5 * 60_000 })
    );
    expect(stdout).toBe('acme--api\nacme--app\napi\napp\napi\napp\n0\n0\n/tmp/control\n');
    expect(readdirSync(join(folder, 'acme--app'))).toEqual(['cart.ts']);
    expect(readFileSync(join(folder, 'acme--api/pay.ts'), 'utf8')).toBe('api\n');
  } finally {
    await endTriage(options, ref);
    store.close();
    await jira.stop();
  }
  expect(existsSync(join(layout.sandboxes, 'triage')) ? readdirSync(join(layout.sandboxes, 'triage')) : []).toEqual([]);
});
