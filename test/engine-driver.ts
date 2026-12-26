// Runs one call of the engine from source, as a process of the factory would, and kills itself at the given step of
// the sandbox, as a crash would. Prints the result as JSON.
// Usage: engine-driver.ts <start|cancel> <step or -> <JSON with home, place, sbx, archon, request or ticket, and times>
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { layoutOf } from '../src/layout.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { openStore } from '../src/state/store.ts';
import { TOKEN } from './stand-in-github.ts';

const [call, killAt, json] = process.argv.slice(2) as [string, string, string];
const { home, place, sbx, archon, request, ticket, pollMs, graceMs, timeLimitMs, raiseAgain } = JSON.parse(json);
const layout = layoutOf(home);
const store = openStore(layout);
const engine = new ArchonEngine({
  ciAllowsRepo: () => true,
  layout,
  store,
  driver: new SbxDriver({ program: sbx, resolve: async () => ['203.0.113.1'] }),
  remote: () => ({ url: place.url, lfsUrl: place.lfsUrl, protocol: 'http' }),
  tokens: async () => TOKEN,
  address: place.address,
  archon,
  sbx,
  pollMs,
  graceMs,
  timeLimitMs,
  raiseAgain,
  onStep: step => {
    if (step === killAt) process.kill(process.pid, 'SIGKILL');
  },
});
if (call === 'start') {
  const result = await engine.start(request).catch((error: Error) => ({ refused: error.message }));
  console.log(JSON.stringify({ ...result, error: 'error' in result ? result.error?.message : undefined }));
} else if (call === 'cancel') {
  console.log(JSON.stringify(await engine.cancel(ticket)));
}
