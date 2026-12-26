// The run with every part real (real/run.ts) against the stand-ins: when a ticket passes, when it fails, and that nothing is
// left each time. `real/ticket.test.ts` runs the same code with the real parts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prefixOf } from '../src/sandbox/ticket-sandbox.ts';
import { runSbx } from '../src/sbx.ts';
import { ticketFolder } from '../src/worktree/names.ts';
import { tempDir } from './helpers.ts';
import { afterTheEnd, GOOD, isClean, logsOf, QUESTION, REPO, TRIVIAL, tried, trivial, WORD } from './real-at.ts';

setDefaultTimeout(120_000);

describe('a ticket from its trigger to its end', () => {
  test('a good one passes, says what it used, and leaves nothing', async () => {
    const run = await tried();
    expect(run.error).toBeUndefined();
    expect(run.said[0]).toMatch(/^Issue #\d+, with the label wozka-real-[0-9a-f]{12}$/);
    expect(run.said).toContain('Triage chose trivial');
    expect(run.said.at(-1)).toMatch(/^trivial succeeded after \d+\.\d minutes\. Tokens: none recorded$/);
    expect(run.at.gitHub.pulls).toHaveLength(1);
    await isClean(run);
  });

  test('a run that fails, named with its logs', async () => {
    const run = await tried({ steps: { trivial: 'exit 3' } });
    expect(run.error?.message).toMatch(/^Run \d+, trivial, failed/);
    expect(run.error?.message).toMatch(/Its last run is run \d+, trivial, which failed/);
    expect(readFileSync(join(logsOf(run.error), 'watch.log'), 'utf8')).toContain('trivial');
    expect(run.said).toContain('Triage chose trivial');
    await isClean(run);
  });

  test('a question of triage', async () => {
    const run = await tried({ steps: { triage: QUESTION } });
    expect(run.error?.message).toStartWith('Triage asked a question, although the issue says everything.\nThe ticket is in questions. Its last run is run');
    expect(run.at.gitHub.pulls).toEqual([]);
    await isClean(run);
  });

  test.each([
    ['another line', `${WORD}; echo "Something else." > "$f"`, 'does not hold the line that was asked for'],
    ['a line more', `${GOOD}; echo "And more." >> "$f"`, 'does not hold the line that was asked for'],
    ['another file too', `${GOOD}; echo changed >> README.md`, 'changes more than it was asked: README.md.'],
    ['only another file', 'echo changed >> README.md', 'changes more than it was asked: README.md.'],
  ])('%s in the pull request', async (_, change, said) => {
    const run = await tried({ steps: { trivial: trivial(change) } });
    expect(run.error?.message).toContain(said);
    await isClean(run);
  });

  test.each([
    ['a branch', /^The ticket ended, and the factory left the branch wozka\/\d+-left\./, (at, _, number) => at.gitHub.git.text(['branch', `wozka/${number}-left`, 'main'])],
    ['an open pull request', /the factory left the pull request https:\S+ open\./, at => at.gitHub.act.reopen(at.gitHub.pulls[0]!.number, 'ana')],
    ['a worktree', /the factory left the worktree\./, (_, layout, number) => mkdirSync(join(layout.worktrees, ticketFolder({ tracker: REPO, key: String(number) })), { recursive: true })],
    ['a sandbox', /the factory left the sandbox wozka-[0-9a-f]{8}-left\./, (at, layout) => runSbx(at.sbx.program, ['create', 'shell', tempDir(), '--name', `${prefixOf(layout)}left`, '--no-input'])],
  ] as [string, RegExp, Parameters<typeof afterTheEnd>[0]][])('%s that the factory leaves is named, and removed by the run', async (_, said, leave) => {
    const run = await tried({ hinder: afterTheEnd(leave) });
    expect(run.error?.message).toMatch(said);
    await isClean(run);
  });

  test('a story, which waits for an approval that nobody gives', async () => {
    const story = `set -e
step() { "$WOZKA_BIN/wozka" host-step "$@"; }
mkdir -p .wozka/out openspec/changes/add-word
echo '## Why' > openspec/changes/add-word/proposal.md
echo 'Propose it' > .wozka/out/commit.md
step commit --text .wozka/out/commit.md
step push --spec
echo 'Propose it' > .wozka/out/spec-pull-request.md
step pull-request --spec --then story-build --text .wozka/out/spec-pull-request.md`;
    const run = await tried({ steps: { triage: TRIVIAL.replace('"trivial"', '"story"'), story } });
    expect(run.error?.message).toStartWith('The ticket waits for an approval of its spec pull request, which this run cannot give.\nThe ticket is in spec-approval.');
    await isClean(run);
  });
});
