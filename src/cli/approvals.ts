import { existsSync } from 'node:fs';
import { layoutOf, type Layout, resolveHome } from '../layout.ts';
import { EXTRAS_FILE } from '../sandbox/extras.ts';
import { ARCHON_FOLDER } from '../guard/content.ts';
import { type ApprovalKind, approvalsOf } from '../state/approvals.ts';
import { openStore } from '../state/store.ts';
import { checkedRepo } from '../worktree/names.ts';
import { command, UsageError } from './command.ts';
import { Told } from '../told.ts';

const NAME = 'approvals';

export const WHAT: Readonly<Record<ApprovalKind, string>> = { archon: `${ARCHON_FOLDER}/`, sandbox: EXTRAS_FILE };

export const approvals = command({
  name: NAME,
  summary: 'List what you approved of repos',
  arguments: [{ name: 'repo', optional: true, help: 'Only of this one, such as github.com/acme/webshop' }],
  options: { json: { type: 'boolean', help: 'Answer in JSON' } },
  async run({ values, args: [repo], context: { env, out } }) {
    const wanted = repo === undefined ? undefined : repoNamed(repo, NAME);
    const layout = factoryIn(env);
    // Opening the store would make one.
    const store = existsSync(layout.state) ? openStore(layout) : undefined;
    const found = store === undefined ? [] : approvalsOf(store, wanted);
    store?.close();
    if (values.json) out(JSON.stringify(found.map(({ content, ...approval }) => ({ ...approval, fingerprint: content })), null, 2));
    else if (found.length === 0) out(`You have approved nothing${wanted === undefined ? '' : ` of ${wanted}`}.`);
    else for (const { repo, kind, content, approvedAt } of found) out(`${approvedAt.slice(0, 10)}  ${repo}  ${WHAT[kind]}  ${content}`);
    return 0;
  },
});

/** The folder of an installed factory. Throws when there is none. */
export function factoryIn(env: Record<string, string | undefined>): Layout {
  const layout = layoutOf(resolveHome(env));
  if (!existsSync(layout.state) && !existsSync(layout.releases)) throw new Told(`There is no factory in ${layout.home}`);
  return layout;
}

export function repoNamed(text: string, command: string): string {
  try {
    return checkedRepo(text);
  } catch (error) {
    throw new UsageError((error as Error).message, command);
  }
}
