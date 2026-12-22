// An engine on the stand-ins for a project with more than one repo: each repo has a stand-in for GitHub of its own, and one
// address leads to all of them, as api.github.com does. For test/jira-repos.test.ts and test/jira-triage.test.ts.
import { join } from 'node:path';
import type { ArchonEngineOptions } from '../src/engine/archon-engine.ts';
import { Git } from '../src/git.ts';
import { approve } from '../src/state/approvals.ts';
import { isProblem, readCommit } from '../src/guard/content.ts';
import { Clone } from '../src/worktree/clone.ts';
import { engineAt } from './engine-at.ts';
import { commit, newUpstream } from './git-repos.ts';
import { type StandInGitHub, standInGitHub } from './stand-in-github.ts';
import { REPO } from './ticket-factory.ts';

export const APP = 'github.com/acme/app';
const servers: { stop(): unknown }[] = [];
export const onStop = (server: { stop(): unknown }): void => void servers.push(server);
/** Call it after each test. */
export const stopRepos = async (): Promise<void> => {
  for (const server of servers.splice(0)) await server.stop();
};

/** One address for the API of `REPO` and `APP`, which `at` holds by then. Stopped by `stopRepos`. */
export function oneAddress(at: Record<string, StandInGitHub>): string {
  const router = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: async request => {
      const { pathname, search } = new URL(request.url);
      const to = pathname.startsWith('/repos/acme/app') ? at[APP]! : at[REPO]!;
      return await fetch(`${to.address}${pathname}${search}`, { method: request.method, headers: request.headers, ...(request.method !== 'GET' && { body: await request.text() }) });
    },
  });
  servers.push(router);
  return `http://127.0.0.1:${router.port}`;
}

/** `engineAt`, whose own repo is `REPO`, with `APP` beside it. */
export async function reposAt(more: Partial<ArchonEngineOptions> = {}) {
  const upstream = await newUpstream({ 'app.ts': 'app\n' });
  const app = await standInGitHub({ repo: APP });
  servers.push(app);
  const publishApp = () => new Git(join(upstream.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', '--force', app.dir, 'HEAD:refs/heads/main']);
  await publishApp();
  const at: Record<string, StandInGitHub> = { [APP]: app };
  const made = await engineAt({
    address: oneAddress(at),
    remote: repo => {
      const { url, lfsUrl } = at[repo.toLowerCase()]!;
      return { url, lfsUrl, protocol: 'http' };
    },
    ...more,
  });
  at[REPO] = made.gitHub;
  return {
    ...made, app,
    /** Commits files on the base branch of a repo, and publishes them. */
    change: async (repo: string, files: Record<string, string>) => {
      await commit(repo === APP ? upstream.dir : made.at.upstream.dir, files);
      await (repo === APP ? publishApp() : made.publish());
    },
    /** Approves the `.archon/` of the latest base branch of a repo, without the command. */
    approve: async (repo: string) => {
      const found = await Clone.use(made.layout, repo, made.options, async clone => {
        await clone.fetch('main');
        return await readCommit(clone, await clone.fetched('main'), made.layout);
      });
      if (found === undefined || isProblem(found)) throw new Error('There is nothing to approve');
      approve(made.store, repo, 'archon', found.fingerprint);
    },
  };
}
