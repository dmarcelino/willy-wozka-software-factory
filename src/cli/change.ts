import * as commands from '../commands.ts';
import { layoutOf, resolveHome } from '../layout.ts';
import { releaseSource } from '../release.ts';
import { type CliContext, command } from './command.ts';

const options = {
  from: { type: 'string', value: 'place', help: 'Take the release from a folder or URL instead of GitHub' },
} as const;

export const install = command({
  name: 'install',
  summary: 'Install this version',
  details: 'Normally started by the installer script.',
  options,
  async run({ values, context }) {
    const { manifest } = context;
    return await change(values.from, context, async options => {
      if (manifest === undefined) throw new Error('Only a release build can be installed, not the source');
      await commands.install(options, { program: process.execPath, manifest });
    });
  },
});

export const update = command({
  name: 'update',
  summary: 'Update the factory and its Archon to the latest release',
  options,
  async run({ values, context }) {
    return await change(values.from, context, commands.update);
  },
});

/** Runs an installation or update that ends in a working state when the user stops it. */
async function change(
  from: string | undefined,
  { env, out, err }: CliContext,
  run: (options: commands.CommandOptions) => Promise<void>
): Promise<number> {
  const stop = new AbortController();
  const onSignal = () => {
    err('Stopping. Please wait while this ends in a working state.');
    stop.abort();
  };
  const options: commands.CommandOptions = {
    layout: layoutOf(resolveHome(env)),
    source: releaseSource(from),
    env,
    log: out,
    warn: err,
    stop: stop.signal,
  };
  process.on('SIGINT', onSignal).on('SIGTERM', onSignal);
  try {
    await run(options);
  } finally {
    process.off('SIGINT', onSignal).off('SIGTERM', onSignal);
  }
  return 0;
}
