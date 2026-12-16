import { realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { type CommandOptions, install, update } from './commands.ts';
import { layoutOf, resolveHome } from './layout.ts';
import type { Manifest } from './manifest.ts';
import { releaseSource } from './release.ts';
import { checkSbx, describeSbx } from './sbx.ts';
import { runSmokeTest } from './smoke-test.ts';

export interface CliContext {
  /** The manifest of this program, or undefined when it runs from source. */
  manifest: Manifest | undefined;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE = `Usage: wozka <command>

Commands:
  version [--json]   Show the versions of the factory, Archon and sbx
  install            Install this version, normally started by the installer script
  update             Update the factory and its Archon to the latest release
  help               Show this text

Options of install and update:
  --from <place>     Take the release from a folder or URL instead of GitHub`;

/** Runs one command and returns the exit code: 0 for success, 1 for a failure, 2 for wrong usage. */
export async function runCli(argv: readonly string[], context: CliContext): Promise<number> {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case 'version':
        return await version(args, context);
      case 'install':
      case 'update':
        return await change(command, args, context);
      case 'smoke-test':
        return await smokeTest(args, context);
      case 'help':
      case '--help':
      case '-h':
        context.out(USAGE);
        return 0;
      default:
        context.err(command === undefined ? USAGE : `Unknown command "${command}".\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    if (isUsageError(error)) {
      context.err(`${(error as Error).message}\n\n${USAGE}`);
      return 2;
    }
    context.err(`Error: ${(error as Error).message}`);
    return 1;
  }
}

function isUsageError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS');
}

async function version(args: string[], { manifest, env, out }: CliContext): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } }, strict: true });
  if (manifest === undefined) {
    out(values.json ? JSON.stringify({ manifest: null }) : 'wozka, running from source (not a release build)');
    return 0;
  }
  const sbx = await checkSbx(manifest.sbxTested, env);
  if (values.json) {
    out(JSON.stringify({ manifest, sbx }, null, 2));
  } else {
    out(`wozka ${manifest.factory}`);
    out(`Archon ${manifest.archon.version} (commit ${manifest.archon.commit})`);
    out(describeSbx(sbx, manifest.sbxTested));
  }
  return 0;
}

async function change(command: 'install' | 'update', args: string[], { manifest, env, out, err }: CliContext): Promise<number> {
  const { values } = parseArgs({ args, options: { from: { type: 'string' } }, strict: true });
  const stop = new AbortController();
  const onSignal = () => {
    err('Stopping. Please wait while this ends in a working state.');
    stop.abort();
  };
  const options: CommandOptions = {
    layout: layoutOf(resolveHome(env)),
    source: releaseSource(values.from),
    env,
    log: out,
    warn: err,
    stop: stop.signal,
  };
  process.on('SIGINT', onSignal).on('SIGTERM', onSignal);
  try {
    if (command === 'update') {
      await update(options);
    } else {
      if (manifest === undefined) throw new Error('Only a release build can be installed, not the source');
      await install(options, { program: process.execPath, manifest });
    }
  } finally {
    process.off('SIGINT', onSignal).off('SIGTERM', onSignal);
  }
  return 0;
}

/** Internal. An older factory calls this on the version it is about to install: see docs/smoke-test.md. */
async function smokeTest(args: string[], { manifest, out }: CliContext): Promise<number> {
  const { values } = parseArgs({ args, options: { scratch: { type: 'string' }, backup: { type: 'string' } }, strict: true });
  if (manifest === undefined) throw new Error('Only a release build can be tested, not the source');
  if (!values.scratch || !isAbsolute(values.scratch)) throw new Error('--scratch must name an empty folder by its full path');
  const release = dirname(realpathSync(process.execPath));
  const report = await runSmokeTest({ manifest, release, scratch: values.scratch, backup: values.backup });
  out(JSON.stringify(report, null, 2));
  return report.ok ? 0 : 1;
}
