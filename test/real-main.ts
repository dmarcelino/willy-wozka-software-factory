// `wozka` with the stand-ins for GitHub, sbx and Archon, and the real poller, dispatcher, triage and engine: for
// test/real-at.ts, in the place of the program of an installed release. WOZKA_TEST_REAL holds the place of the
// stand-in for GitHub as JSON. A wait between two passes is short.
import { delimiter, join } from 'node:path';
import { runCli } from '../src/cli.ts';
import { hostStepCommand } from '../src/cli/host-step.ts';
import { status } from '../src/cli/status.ts';
import { watchCommand } from '../src/cli/watch.ts';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { archonProgram, claudeProgram, layoutOf, resolveHome } from '../src/layout.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { sweep } from '../src/sandbox/ticket-sandbox.ts';
import { TOKEN } from './stand-in-github.ts';

const { url, lfsUrl, address } = JSON.parse(process.env.WOZKA_TEST_REAL!) as { url: string; lfsUrl: string; address: string };
const layout = layoutOf(resolveHome(process.env));
// The last folder of the PATH, as real/run.ts makes it. A Linux may have an sbx of its own in the system's folders.
const sbx = join(process.env.PATH!.split(delimiter).at(-1)!, 'sbx');
const github = { tokens: async () => TOKEN, appKeys: async () => undefined, address, remote: () => ({ url, lfsUrl, protocol: 'http' as const }) };
const driver = new SbxDriver({ program: process.env.WOZKA_SBX || sbx, resolve: async () => ['203.0.113.1'] });
const [out, err] = [(line: string) => console.log(line), (line: string) => void process.stderr.write(`${line}\n`)];

const watch = watchCommand({
  tokens: github.tokens, appKeys: github.appKeys, address,
  sweep: store => sweep({ layout, store, driver }),
  sleep: async (ms, signal) => {
    for (const deadline = Date.now() + Math.min(ms, 200); !signal.aborted && Date.now() < deadline; ) await Bun.sleep(20);
  },
  dispatch: (store, ciAllows, ciAllowsRepo) => {
    const shared = { ...github, layout, store, driver };
    const engine = new ArchonEngine({
      ...shared, sbx, ciAllowsRepo, warn: err, raiseAgain: false, pollMs: 100, graceMs: 5_000,
      archon: { program: archonProgram(layout.current), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) },
    });
    return new Dispatcher({ ...shared, engine, say: err, out, err, ciAllows, stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
  },
});
process.exitCode = await runCli(process.argv.slice(2), { manifest: undefined, env: process.env, out, err }, [watch, status, hostStepCommand(github)]);
