// `wozka` with a folder in the place of GitHub, for tests with a terminal. WOZKA_TEST_UPSTREAM names the folder.
import { runCli } from '../src/cli.ts';
import { approvals } from '../src/cli/approvals.ts';
import { approveCommand } from '../src/cli/approve.ts';
import { revoke } from '../src/cli/revoke.ts';

const approve = approveCommand({ remote: () => ({ url: process.env.WOZKA_TEST_UPSTREAM!, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' }) });
process.exitCode = await runCli(process.argv.slice(2), {
  manifest: undefined,
  env: process.env,
  out: line => console.log(line),
  err: line => void process.stderr.write(`${line}\n`),
}, [approve, approvals, revoke]);
