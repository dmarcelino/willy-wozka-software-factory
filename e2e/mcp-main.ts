// `wozka` with the stand-ins for GitHub and sbx, for the MCP server and the `wozka spec` processes that it starts
// (e2e/mcp.test.ts). The compiled program cannot take its place there: a release has no way to be pointed at another server
// than GitHub. WOZKA_TEST_GITHUB_AT holds the addresses as JSON, and WOZKA_TEST_SBX the path of the stand-in for sbx.
import { runCli } from '../src/cli.ts';
import { config } from '../src/cli/config.ts';
import { mcpCommand } from '../src/cli/mcp.ts';
import { specCommand } from '../src/cli/spec.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { TOKEN } from '../test/stand-in-github.ts';

const { url, lfsUrl, address } = JSON.parse(process.env.WOZKA_TEST_GITHUB_AT!) as Record<'url' | 'lfsUrl' | 'address', string>;
const tokens = async () => TOKEN;
const driver = new SbxDriver({ program: process.env.WOZKA_TEST_SBX!, resolve: async () => ['203.0.113.1'] });
process.exitCode = await runCli(process.argv.slice(2), {
  manifest: undefined,
  env: process.env,
  out: line => console.log(line),
  err: line => void process.stderr.write(`${line}\n`),
}, [mcpCommand({ tokens, address }), specCommand({ remote: () => ({ url, lfsUrl, protocol: 'http' }), tokens, address, driver }), config]);
