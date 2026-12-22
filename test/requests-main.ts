// `wozka requests` with stand-ins, for tests with a terminal or in processes of their own: GitHub at WOZKA_TEST_GITHUB, a repo at
// WOZKA_TEST_UPSTREAM, and sbx at WOZKA_TEST_SBX. With WOZKA_TEST_ASK, the keys of the settings to ask for, it asks instead.
import { runCli } from '../src/cli.ts';
import { approveCommand } from '../src/cli/approve.ts';
import { requestsCommand } from '../src/cli/requests.ts';
import { askConfig } from '../src/control/requests.ts';
import { mcpSource } from '../src/control/source.ts';
import { layoutOf } from '../src/layout.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { TOKEN } from './stand-in-github.ts';

const { WOZKA_TEST_ASK: ask, WOZKA_TEST_GITHUB: address, WOZKA_TEST_UPSTREAM: upstream, WOZKA_TEST_SBX: sbx, WOZKA_HOME: home } = process.env;
if (ask !== undefined) {
  for (const value of ask.split(' ')) {
    try {
      await askConfig(layoutOf(home!), { action: 'set', key: 'parallel', value }, mcpSource('claude-code'));
      console.log('asked');
    } catch (error) {
      console.log((error as Error).message);
    }
  }
} else {
  const remote = () => ({ url: upstream!, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' as const });
  const driver = sbx === undefined ? undefined : new SbxDriver({ program: sbx, resolve: async () => ['203.0.113.1'] });
  process.exitCode = await runCli(process.argv.slice(2), { manifest: undefined, env: process.env, out: line => console.log(line), err: line => void process.stderr.write(`${line}\n`) }, [
    requestsCommand({ remote, driver, tokens: async () => TOKEN, address, engine: { forget: async () => [] } }), approveCommand({ remote }),
  ]);
}
