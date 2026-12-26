// Runs an installation or update from source and kills itself at the given step, as a crash would.
// Usage: driver.ts <install|update> <factory folder> <release folder> <step>
import { join } from 'node:path';
import { type CommandOptions, install, update } from '../src/commands.ts';
import { exec } from '../src/exec.ts';
import { layoutOf } from '../src/layout.ts';
import { parseManifest } from '../src/manifest.ts';
import { factoryFile } from '../src/platform.ts';
import { releaseSource } from '../src/release.ts';

const [command, home, release, killAt] = process.argv.slice(2) as [string, string, string, string];
const options: CommandOptions = {
  layout: layoutOf(home),
  source: releaseSource(release),
  env: process.env,
  log: line => console.log(line),
  warn: () => {},
  onStep: step => {
    if (step === killAt) process.kill(process.pid, 'SIGKILL');
  },
};
if (command === 'install') {
  const program = join(release, factoryFile());
  const { stdout } = await exec(program, ['version', '--json'], { cwd: '/', env: {}, timeoutMs: 30_000 });
  await install(options, { program, manifest: parseManifest(JSON.parse(stdout).manifest) });
} else {
  await update(options);
}
