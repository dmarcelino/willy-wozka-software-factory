// The factory with every part real: an installed release, Archon, sbx, Claude and GitHub, with no stand-in. It uses the
// Claude plan of the person who runs it. Started with `bun run test:real` only: docs/testing.md, "The run with every part real".
import { setDefaultTimeout, test } from 'bun:test';
import { INSTALL_LIMIT_MS, installRelease, readyFor, tryTicket } from './run.ts';

// 60 minutes for the pull request, 10 for the end of the ticket, and the rest to start and to clean up.
setDefaultTimeout(INSTALL_LIMIT_MS + 110 * 60_000);

const ready = await readyFor(process.env);

const stopping = new AbortController();
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, () => stopping.abort());

test('a ticket goes from its trigger to a pull request with what it asked for, and its end leaves nothing of it running', async () => {
  await tryTicket(ready, { install: installRelease, say: line => console.log(line), signal: stopping.signal });
});
