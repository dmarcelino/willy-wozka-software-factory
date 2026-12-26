import { NotApproved } from '../guard/guard.ts';
import type { Layout } from '../layout.ts';
import { isApproved } from '../state/approvals.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { Clone, type RepoFiles } from '../worktree/clone.ts';
import { describeExtras, EXTRAS_FILE, type Extras, readExtras } from './extras.ts';
import { DEFAULT_FROM, namedVersion, type Needs, needsOf, PRESETS, type StackTool, TOOLS, type ToolVersion, withFactoryTools } from './presets.ts';
import type { Site } from './sites.ts';

// What the one sandbox of a ticket needs for all its repos: docs/superprojects.md, "The sandbox".

/** What one repo of a ticket needs, with its files, for a version that only the first one names. */
export interface RepoNeeds {
  repo: string;
  files: RepoFiles;
  needs: Needs;
}

/** The repos of a ticket, the first one first. */
type Parts = readonly { repo: string; base: string }[];

/**
 * What the repos of a ticket need, each read from its base branch in the factory's clone, and the sites that their
 * `.wozka/sandbox.yaml` ask for. Throws a `NotApproved` that names every repo that asks for more than the developer
 * approved for that repo.
 */
export async function needsFor({ layout, store }: { layout: Pick<Layout, 'repos' | 'credentials'>; store: Store }, parts: Parts, ticket: Ref): Promise<{ needs: Needs; sites: Site[] }> {
  const found: (RepoNeeds & { extras: Extras | undefined })[] = [];
  const refusals: NotApproved[] = [];
  for (const [index, { repo, base }] of parts.entries()) {
    await naming(parts.length > 1 ? repo : undefined, async () => {
      const clone = Clone.reader(layout, repo);
      const files = await clone.files(await clone.fetched(base));
      const extras = await readExtras(files);
      if (extras !== undefined && !isApproved(store, repo, 'sandbox', extras.sha256)) {
        // The branch can have moved since the check at the start of the run.
        refusals.push(new NotApproved({ repo, base, ...(index === 0 && { ticket }) }, [{ where: 'base branch', kind: 'sandbox', files: [EXTRAS_FILE], asks: describeExtras(extras) }], 'No sandbox was started.'));
        return;
      }
      found.push({ repo, files, needs: await needsOf(files, extras?.tools), extras });
    });
  }
  if (refusals.length > 0) throw together(refusals);
  // Where two name one site, full access wins: src/sandbox/sites.ts, `merged`.
  return { needs: withFactoryTools(await needsOfAll(found)), sites: found.flatMap(({ extras }) => extras?.sites ?? []) };
}

/** One refusal for several repos. Its message has what each asks for and the command for each. */
export function together(refusals: readonly NotApproved[]): NotApproved {
  const [first, ...others] = refusals as [NotApproved, ...NotApproved[]];
  return others.length === 0 ? first : Object.assign(first, { others, message: refusals.map(({ message }) => message).join('\n') });
}

/**
 * The tools and registries of all of them. Of each tool there is one version: the one that the first repo names, or else
 * the one that the others name. Throws when those do not agree.
 */
export async function needsOfAll(repos: readonly RepoNeeds[]): Promise<Needs> {
  const [first, ...others] = repos as [RepoNeeds, ...RepoNeeds[]];
  if (others.length === 0) return first.needs;
  const tools: ToolVersion[] = [];
  for (const tool of TOOLS) {
    const asked = repos.flatMap(({ repo, needs }) => needs.tools.filter(found => found.tool === tool).map(found => ({ repo, ...found })));
    if (asked.length === 0) continue;
    // Also for a tool that its own code does not use.
    const own = asked.find(({ repo, from }) => repo === first.repo && from !== DEFAULT_FROM) ?? (await naming(first.repo, () => namedVersion(first.files, tool)));
    if (own !== undefined) {
      tools.push({ tool, version: own.version, from: own.from });
      continue;
    }
    const named = asked.filter(({ from }) => from !== DEFAULT_FROM);
    tools.push(agreed(tool, named.length > 0 ? named : asked, first.repo));
  }
  const wrappers = new Map(repos.flatMap(({ needs }) => needs.wrappers.map(archive => [archive.url, archive] as const)));
  return {
    presets: PRESETS.filter(preset => repos.some(({ needs }) => needs.presets.includes(preset))),
    tools,
    wrappers: [...wrappers.values()].sort((a, b) => (a.url < b.url ? -1 : 1)),
  };
}

/** Whether one version is the other, or a shorter form of it: `20` and `20.11.1`. */
const agree = (one: string, other: string): boolean => `${one}.`.startsWith(`${other}.`) || `${other}.`.startsWith(`${one}.`);

function agreed(tool: StackTool, asked: readonly (ToolVersion & { repo: string })[], superproject: string): ToolVersion {
  const longest = asked.reduce((most, next) => (next.version.length > most.version.length ? next : most));
  if (asked.every(({ version }) => agree(version, longest.version))) return { tool, version: longest.version, from: longest.from };
  // `zulu-17` is how the factory installs Java 17: src/sandbox/presets.ts.
  const list = asked.map(({ repo, version, from }) => `  ${version.replace(/^zulu-/, '')} in ${repo} (${from})`);
  throw new Error(
    `The submodules ask for versions of ${tool} that do not agree, and a sandbox has one:\n${list.join('\n')}\n` +
      `No sandbox was made. ${superproject} can name the one to use, in ${EXTRAS_FILE} or in a version file of its own.`
  );
}

/** Says of which repo an error is, where a ticket has several. */
async function naming<T>(repo: string | undefined, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (repo === undefined || error instanceof NotApproved) throw error;
    throw new Error(`${repo}: ${(error as Error).message}`);
  }
}
