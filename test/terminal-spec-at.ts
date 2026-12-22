// A spec from the terminal, as `wozka spec start` and `wozka spec hand-off` leave it, with the poller, the engine on the
// stand-ins and a dispatcher as `wozka watch` makes them: for test/dispatch-events.test.ts and test/review-loop.test.ts.
import { beginDeveloperSpecIn } from '../src/spec/developer.ts';
import { recordEvent } from '../src/state/events.ts';
import { moveTicket, recordTicket, type Ref } from '../src/state/tickets.ts';
import { ensureWorktree } from '../src/worktree/worktrees.ts';
import { Clone } from '../src/worktree/clone.ts';
import { AUTHOR } from './git-repos.ts';
import { pullAt } from './pull-at.ts';
import { REPO, writeFiles } from './ticket-factory.ts';

export const CHANGE = {
  'openspec/changes/export-orders/proposal.md': '# Proposal\n\nExport the orders.\n',
  'openspec/changes/export-orders/tasks.md': '# Tasks\n\n- [ ] 1.1 Add the export\n',
};

/** Ticket `spec-export-orders`, its worktree with the change committed, and its record. Its build runs `script`. */
export async function terminalSpecAt(script = 'true') {
  const at = await pullAt();
  at.workflow('story-build', 'name: story-build\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n');
  at.step('story-build', `git rev-parse HEAD > "${at.mark('head')}-$(ls "${at.mark('')}" | grep -c '^head-')"; ${script}`);
  const ref: Ref = { tracker: REPO, key: 'spec-export-orders' };
  recordTicket(at.store, ref);
  moveTicket(at.store, ref, 'triage', 'spec');
  const worktree = await ensureWorktree(at.options, ref, { repo: REPO, title: '' });
  writeFiles(worktree.folder, CHANGE);
  const commit = await Clone.use(at.layout, REPO, at.options, async clone => {
    const git = clone.worktree(worktree.folder);
    await git.text(['add', '--all', '--', ':(top)openspec']);
    await git.text(['commit', '--quiet', '--message', "Hand over the developer's spec"], { author: AUTHOR });
    return (await git.text(['rev-parse', 'HEAD'])).trim();
  });
  at.store.transaction(db => beginDeveloperSpecIn(db, ref, { repo: REPO, branch: worktree.branch, commit, change: 'export-orders' }));
  let handOvers = 0;
  /** A handoff's event, as `wozka spec hand-off` records it. */
  const handOver = () =>
    recordEvent(at.store, { tracker: REPO, key: `handed-over-${Date.now() + handOvers++}`, ticket: ref, thread: ref.key, kind: 'handed-over', actor: null, happenedAt: new Date().toISOString(), via: 'terminal' });
  const runs = () => at.workflows(ref).map(({ workflow, state }) => `${workflow} ${state}`);
  return { ...at, ref, worktree, commit, handOver, runs };
}
