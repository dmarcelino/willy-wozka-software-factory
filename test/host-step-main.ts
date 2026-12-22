// `wozka` with the stand-in for GitHub, for tests of the steps that write there. A release cannot be pointed at another
// server. WOZKA_TEST_GITHUB_AT holds its addresses as JSON, with `repos` when a repo has an address of its own for git. With
// WOZKA_TEST_JIRA_AT, the address of the stand-in for Jira, it knows that one too.
import { runCli } from '../src/cli.ts';
import { hostStepCommand } from '../src/cli/host-step.ts';
import { TOKEN } from './stand-in-github.ts';
import { JIRA_TOKEN } from './stand-in-jira.ts';

interface Place { url: string; lfsUrl: string }
const { url, lfsUrl, address, repos = {} } = JSON.parse(process.env.WOZKA_TEST_GITHUB_AT!) as Place & { address: string; repos?: Record<string, Place> };
const jiraAddress = process.env.WOZKA_TEST_JIRA_AT;
const hostStep = hostStepCommand({
  remote: repo => ({ ...(repos[repo.toLowerCase()] ?? { url, lfsUrl }), protocol: 'http' }), tokens: async () => TOKEN, address,
  ...(jiraAddress !== undefined && { jiraTokens: async () => JIRA_TOKEN, jiraAddress }),
});
process.exitCode = await runCli(process.argv.slice(2), {
  manifest: undefined,
  env: process.env,
  out: line => console.log(line),
  err: line => void process.stderr.write(`${line}\n`),
}, [hostStep]);
