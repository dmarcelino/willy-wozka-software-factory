// An engine on the stand-ins: Archon of test/stand-in-archon.sh, sbx and GitHub, with a ticket that has its worktree.
// For test/triage.test.ts and the test files whose name starts with `engine`.
import { afterEach } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArchonEngine, type ArchonEngineOptions } from '../src/engine/archon-engine.ts';
import { initRepo } from '../src/git.ts';
import { eventsOf, newEvents, recordEvent } from '../src/state/events.ts';
import type { Ref } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { fillStandIn } from './releases.ts';
import { ticketAtGitHub } from './ticket-at-github.ts';
import { REPO, TICKET, writeFiles } from './ticket-factory.ts';

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

export const BUILD = 'name: build\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n';

/** A ticket with its worktree and sandbox, the stand-ins, and an engine with the developer's workflow `build`. */
export async function engineAt(more: Partial<ArchonEngineOptions> = {}) {
  const made = await ticketAtGitHub();
  stops.push(made.gitHub.stop);
  const { layout, store } = made.at;
  const release = tempDir();
  fillStandIn(release, '0.20.0-wozka.1', 'a'.repeat(40));
  const archon = { program: join(release, 'archon', 'archon'), home: join(tempDir(), 'archon'), launch: tempDir(), tmp: tempDir(), claude: '/made/up/bin/claude' };
  await initRepo(archon.launch);
  mkdirSync(join(archon.home, 'steps'), { recursive: true });
  const options: ArchonEngineOptions = { ciAllowsRepo: () => true, ...made.options, archon, sbx: made.at.sbx.program, pollMs: 100, graceMs: 5_000, ...more };
  const engine = new ArchonEngine(options);
  const workflow = (name: string, text: string) => writeFiles(layout.workflows, { [`${name}.yaml`]: text });
  workflow('build', BUILD);
  let n = 0;
  const event = (ticket: Ref = TICKET) => {
    const key = `comment-${7000 + ++n}`;
    recordEvent(store, { tracker: ticket.tracker, key, ticket, thread: ticket.key, kind: 'comment', actor: 501, happenedAt: made.gitHub.now(), via: 'comment', comment: key });
    return eventsOf(store, ticket).find(found => found.key === key)!.id;
  };
  const marks = tempDir();
  return {
    ...made, layout, store, engine, options, archon, event, workflow, marks,
    /** What the stand-in Archon runs as the workflow: a script in the worktree. */
    archonHome: archon.home,
    step: (name: string, script: string) => writeFileSync(join(archon.home, 'steps', name), script),
    start: (id: number, workflow = 'build', ticket: Ref = TICKET) => engine.start({ event: id, workflow, wish: { repo: REPO, title: ticket === TICKET ? 'Cart' : 'Other' } }),
    config: (text: string) => writeFileSync(layout.config, `projects:\n  - repo: ${REPO}\n${text}`, { mode: 0o600 }),
    /** Archon's runs, and its hold. Empty when Archon was never asked. */
    archonDb: () => (existsSync(join(archon.home, 'archon.db')) ? readFileSync(join(archon.home, 'archon.db'), 'utf8') : ''),
    isNew: (id: number) => newEvents(store).some(found => found.id === id),
    mark: (name: string) => join(marks, name),
    /** A holder in a process of its own. */
    drive: (call: 'start' | 'cancel', input: { event?: number; workflow?: string; ticket?: Ref; raiseAgain?: boolean }, killAt = '-') => {
      const ticket = input.ticket ?? TICKET;
      const json = JSON.stringify({
        home: layout.home, place: JSON.parse(made.place), sbx: made.at.sbx.program, archon, pollMs: options.pollMs, graceMs: options.graceMs, timeLimitMs: options.timeLimitMs, raiseAgain: input.raiseAgain,
        request: { event: input.event, workflow: input.workflow ?? 'build', wish: { repo: REPO, title: ticket === TICKET ? 'Cart' : 'Other' } }, ticket,
      });
      return Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'engine-driver.ts'), call, killAt, json], {
        cwd: '/', env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, stdout: 'pipe', stderr: 'pipe',
      });
    },
  };
}
export type At = Awaited<ReturnType<typeof engineAt>>;
