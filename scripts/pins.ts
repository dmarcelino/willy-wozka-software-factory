import pins from '../pins.json';

/** What every release is built from. Change it only in a change of its own. */
export const PINS: { archon: { repository: string; commit: string; version: string }; sbxTested: string[] } = pins;

export const ROOT = new URL('..', import.meta.url).pathname;

/** Runs a build step with its output shown. Throws when it fails. */
export async function step(command: string[], options: { cwd?: string; env?: Record<string, string> } = {}): Promise<void> {
  const child = Bun.spawn(command, {
    cwd: options.cwd ?? ROOT,
    env: options.env ?? process.env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const code = await child.exited;
  if (code !== 0) throw new Error(`${command.slice(0, 3).join(' ')} failed with exit code ${code}`);
}
