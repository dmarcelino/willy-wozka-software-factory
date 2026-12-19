// Runs one worktree call from source and kills itself at the given step, as a crash would.
// Usage: worktree-driver.ts <ensure|update|leave|remove|commit> <step or -> <JSON with home, url, lfsUrl, gitLfs, ticket, wanted, at>
import { layoutOf } from '../src/layout.ts';
import { openStore } from '../src/state/store.ts';
import { ensureWorktree, removeWorktree, updateWorktree, type WorktreeOptions } from '../src/worktree/worktrees.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { commitWorktree } from '../src/worktree/commit.ts';
import { AUTHOR } from './git-repos.ts';

const [call, killAt, json] = process.argv.slice(2) as [string, string, string];
const { home, url, lfsUrl, gitLfs, ticket, wanted, at = 0 } = JSON.parse(json);
const layout = layoutOf(home);
const onStep = (step: string) => {
  if (step === killAt) process.kill(process.pid, 'SIGKILL');
};
const options: WorktreeOptions = {
  layout,
  store: openStore(layout),
  remote: () => ({ url, lfsUrl, protocol: 'file' }),
  gitLfs,
  onStep,
};
// So that several start at the same moment.
while (Date.now() < at) {}
if (call === 'ensure') console.log(JSON.stringify(await ensureWorktree(options, ticket, wanted)));
else if (call === 'update') console.log(JSON.stringify(await updateWorktree(options, ticket, AUTHOR)));
else if (call === 'leave') console.log(JSON.stringify(await updateWorktree(options, ticket, AUTHOR, { leaveConflict: true })));
else if (call === 'commit') console.log(JSON.stringify(await commitWorktree({ ...options, layout, onStep }, ticket, { author: AUTHOR, message: Outgoing.message('Work'), secrets: [] })));
else await removeWorktree(options, ticket);
