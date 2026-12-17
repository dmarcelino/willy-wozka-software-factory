// `wozka` with the stand-in for GitHub, for tests of the steps that write there. A release cannot be pointed at another
// server. WOZKA_TEST_GITHUB_AT holds its addresses as JSON.
import { runCli } from '../src/cli.ts';
import { hostStepCommand } from '../src/cli/host-step.ts';
import { TOKEN } from './stand-in-github.ts';

const { url, lfsUrl, address } = JSON.parse(process.env.WOZKA_TEST_GITHUB_AT!) as { url: string; lfsUrl: string; address: string };
const hostStep = hostStepCommand({ remote: () => ({ url, lfsUrl, protocol: 'http' }), tokens: async () => TOKEN, address });
process.exitCode = await runCli(process.argv.slice(2), {
  manifest: undefined,
  env: process.env,
  out: line => console.log(line),
  err: line => void process.stderr.write(`${line}\n`),
}, [hostStep]);
