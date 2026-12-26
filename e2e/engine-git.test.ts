// The git that Archon gets for a run, with the real Archon and the engine: docs/worktrees.md, "The git of a run". Needs no
// Docker and uses no model: docs/testing.md says how to run it. For a ticket with one repo. The same for several is in
// e2e/superproject-archon.test.ts, and the program itself in test/engine-git.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { SYSTEM_PATH } from '../src/exec.ts';
import { claudeProgram } from '../src/layout.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { ticketAtGitHub } from '../test/ticket-at-github.ts';
import { REPO, TICKET, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';
import { leadAway, looksIn, sideBySide, workflow } from './side-by-side.ts';

setDefaultTimeout(240_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** A run of a developer's workflow through the engine, in which the worktree's `.git` file is replaced while Archon looks. */
async function attempt({ systemGit }: { systemGit: boolean }) {
  const made = await ticketAtGitHub({ files: { 'README.md': 'example\n', '.gitignore': 'started.jsonl\n' } });
  stops.push(made.gitHub.stop);
  const { layout, store, sbx } = made.at;
  await installAgents(layout, sbx.program);
  const marks = tempDir();
  const trace = join(tempDir(), 'trace');
  const program = writeProgram(join(tempDir(), 'program'), `#!/bin/sh\necho ran >> '${marks}/ran'\nexec cat\n`);
  // Archon as the engine starts it, with a trace. For the control, without the factory's folder on its PATH.
  const archon = writeProgram(join(tempDir(), 'archon'), `#!/bin/sh\nexport GIT_TRACE2_EVENT='${trace}'\n${systemGit ? `export PATH='${SYSTEM_PATH}'\n` : ''}exec '${join(layout.current, 'archon', 'archon')}' "$@"\n`);
  writeFiles(layout.workflows, { 'own.yaml': workflow('own', sideBySide(leadAway(program), marks, trace)) });
  const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...made.options, archon: { program: archon, home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) }, sbx: sbx.program, pollMs: 200 });
  recordEvent(store, { tracker: REPO, key: 'comment-1', ticket: TICKET, thread: TICKET.key, kind: 'comment', actor: 501, happenedAt: made.gitHub.now(), via: 'comment', comment: 'comment-1' });
  const result = await engine.start({ event: eventsOf(store, TICKET).find(({ key }) => key === 'comment-1')!.id, workflow: 'own', wish: { repo: REPO, title: 'Cart' } });
  const time = (name: string) => Number(readFileSync(join(marks, name), 'utf8'));
  return {
    run: result.started ? result.run.state : undefined,
    // Without this, the program had no chance to run.
    looked: looksIn(readFileSync(trace, 'utf8')).some(at => at > time('begin') && at < time('end')),
    ran: existsSync(join(marks, 'ran')),
    left: readdirSync(layout.runs),
  };
}

describe.concurrent('escape: the .git file is replaced while another step is tried again', () => {
  test('the planted program does not run on the host, and the run goes on', async () => {
    expect(await attempt({ systemGit: false })).toEqual({ run: 'succeeded', looked: true, ran: false, left: [] });
  });
  test('control: with the git of the system, it runs', async () => {
    expect(await attempt({ systemGit: true })).toMatchObject({ looked: true, ran: true });
  });
});
