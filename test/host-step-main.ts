// `wozka` with the stand-in for GitHub, for tests of the steps that write there. A release cannot be pointed at another
// server. WOZKA_TEST_GITHUB_AT holds its addresses as JSON, with `repos` when a repo has an address of its own for git. With
// WOZKA_TEST_JIRA_AT, the address of the stand-in for Jira, it knows that one too. WOZKA_TEST_APP_KEYS is a file with the keys
// of GitHub Apps by their id, in the place of the credential store. With WOZKA_TEST_CREDENTIALS, a `CredentialPlace` as JSON,
// the token for GitHub comes from the factory's own store there.
import { readFileSync } from 'node:fs';
import { runCli } from '../src/cli.ts';
import { hostStepCommand } from '../src/cli/host-step.ts';
import { credentialStore } from '../src/credentials/store.ts';
import { storedTokens } from '../src/github/token.ts';
import { layoutOf, resolveHome } from '../src/layout.ts';
import { TOKEN } from './stand-in-github.ts';
import { JIRA_TOKEN } from './stand-in-jira.ts';

interface Place { url: string; lfsUrl: string }
const { url, lfsUrl, address, repos = {} } = JSON.parse(process.env.WOZKA_TEST_GITHUB_AT!) as Place & { address: string; repos?: Record<string, Place> };
const jiraAddress = process.env.WOZKA_TEST_JIRA_AT;
const keysAt = process.env.WOZKA_TEST_APP_KEYS;
const credentialsAt = process.env.WOZKA_TEST_CREDENTIALS;
const hostStep = hostStepCommand({
  remote: repo => ({ ...(repos[repo.toLowerCase()] ?? { url, lfsUrl }), protocol: 'http' }), tokens: credentialsAt === undefined ? async () => TOKEN : storedTokens(credentialStore(layoutOf(resolveHome(process.env)), process.env, JSON.parse(credentialsAt))), address,
  appKeys: async id => (keysAt === undefined ? undefined : (JSON.parse(readFileSync(keysAt, 'utf8')) as Record<string, string>)[id]),
  ...(jiraAddress !== undefined && { jiraTokens: async () => JIRA_TOKEN, jiraAddress }),
});
process.exitCode = await runCli(process.argv.slice(2), {
  manifest: undefined,
  env: process.env,
  out: line => console.log(line),
  err: line => void process.stderr.write(`${line}\n`),
}, [hostStep]);
