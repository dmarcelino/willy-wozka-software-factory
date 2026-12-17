import { existsSync } from 'node:fs';
import { forget } from '../guard/kept.ts';
import { revoke as takeBack } from '../state/approvals.ts';
import { openStore } from '../state/store.ts';
import { Clone } from '../worktree/clone.ts';
import { cloneFolder } from '../worktree/names.ts';
import { factoryIn, repoNamed, WHAT } from './approvals.ts';
import { command } from './command.ts';

const NAME = 'revoke';

export const revoke = command({
  name: NAME,
  summary: 'Take back everything you approved of a repo',
  details: 'From then on, the factory starts nothing for that repo until you approve its files again. A run that is active ends at its next check.',
  arguments: [{ name: 'repo', help: 'Such as github.com/acme/webshop' }],
  async run({ args: [name], context: { env, out } }) {
    const repo = repoNamed(name!, NAME);
    const layout = factoryIn(env);
    const store = existsSync(layout.state) ? openStore(layout) : undefined;
    const taken = store === undefined ? [] : takeBack(store, repo);
    store?.close();
    if (taken.length === 0) {
      out(`You had approved nothing of ${repo}.`);
      return 0;
    }
    if (existsSync(cloneFolder(layout, repo))) {
      const clone = Clone.reader(layout, repo);
      for (const { kind, content } of taken) await forget(clone, kind, content);
    }
    out(`Taken back for ${repo}: ${taken.length} approval${taken.length === 1 ? '' : 's'}, of ${[...new Set(taken.map(({ kind }) => WHAT[kind]))].sort().join(' and ')}.`);
    return 0;
  },
});
