// `wozka mcp` and the commands it starts, with stand-ins, for tests in processes of their own: GitHub at WOZKA_TEST_GITHUB, whose git is
// at WOZKA_TEST_GIT and WOZKA_TEST_LFS, Jira at WOZKA_TEST_JIRA, and sbx at WOZKA_TEST_SBX.
import { runCli } from '../src/cli.ts';
import { mcpCommand } from '../src/cli/mcp.ts';
import { specCommand } from '../src/cli/spec.ts';
import { startCommand } from '../src/cli/start.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { TOKEN } from './stand-in-github.ts';
import { JIRA_TOKEN } from './stand-in-jira.ts';

const { WOZKA_TEST_GITHUB: address, WOZKA_TEST_GIT: url, WOZKA_TEST_LFS: lfsUrl, WOZKA_TEST_JIRA: jiraAddress, WOZKA_TEST_SBX: sbx } = process.env;
const elsewhere = { tokens: async () => TOKEN, address, jiraTokens: async () => JIRA_TOKEN, jiraAddress };
const spec = specCommand({
  ...elsewhere, remote: () => ({ url: url!, lfsUrl: lfsUrl!, protocol: 'http' }), engine: { forget: async () => [] },
  ...(sbx !== undefined && { driver: new SbxDriver({ program: sbx, resolve: async () => ['203.0.113.1'] }) }),
});
process.exitCode = await runCli(process.argv.slice(2), { manifest: undefined, env: process.env, out: line => console.log(line), err: line => void process.stderr.write(`${line}\n`) }, [mcpCommand(elsewhere), spec, startCommand(elsewhere)]);
