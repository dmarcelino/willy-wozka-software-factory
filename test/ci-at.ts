// The workflows of repos on the stand-in for GitHub, for the tests of what CI gives to code that nobody read.
import type { StandInGitHub } from './stand-in-github.ts';
import { AUTHOR } from './git-repos.ts';

/**
 * A workflow with a job `e2e` that uses a secret, and gets nothing else. `more` are lines of the job, such as its condition.
 * `rights` is the value of `permissions`, and empty for a workflow that states none.
 */
export const workflow = ({ on = '{ pull_request: { types: [opened, synchronize, reopened, labeled] } }', job = 'e2e', more = '', secret = 'DEPLOY_KEY', rights = '{ contents: read }', runner = 'ubuntu-latest' } = {}): string =>
  `on: ${on}\n${rights === '' ? '' : `permissions: ${rights}\n`}jobs:\n  ${job}:\n    runs-on: ${runner}\n${more === '' ? '' : `    ${more}\n`}    steps:\n      - run: bun test\n        env: { KEY: "\${{ secrets.${secret} }}" }\n`;

/** The condition that docs/github.md shows. */
export const GATE = "if: ${{ !startsWith(github.head_ref || github.ref_name, 'wozka/') || (github.event.action == 'labeled' && github.event.label.name == 'ci-ok') }}";

/** Commits files on the repo's default branch, or takes them away with `undefined`. A text that begins with `->` makes a link, and one with `@` a submodule at that commit. */
export async function put(gitHub: Pick<StandInGitHub, 'git'>, files: Record<string, string | Uint8Array | undefined>, branch = 'main'): Promise<string> {
  const { git } = gitHub;
  const before = (await git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1] })).stdout.trim();
  const entries = new Map<string, string>();
  if (before !== '') for (const line of (await git.text(['ls-tree', '-r', '-z', before])).split('\0')) if (line !== '') entries.set(line.slice(line.indexOf('\t') + 1), line.slice(0, line.indexOf('\t')));
  for (const [name, content] of Object.entries(files)) {
    if (content === undefined) {
      entries.delete(name);
      continue;
    }
    if (typeof content === 'string' && /^@[0-9a-f]{40}$/.test(content)) {
      entries.set(name, `160000 commit ${content.slice(1)}`);
      continue;
    }
    const isLink = typeof content === 'string' && content.startsWith('->');
    let sha = '';
    await git.feed(['hash-object', '-w', '--stdin'], (isLink ? content.slice(2) : content) as string, chunk => void (sha += chunk.toString()));
    entries.set(name, `${isLink ? '120000' : '100644'} blob ${sha.trim()}`);
  }
  const treeOf = async (all: [string, string][]): Promise<string> => {
    const lines: string[] = [];
    const folders = new Map<string, [string, string][]>();
    for (const [name, entry] of all) {
      const at = name.indexOf('/');
      if (at < 0) lines.push(`${entry}\t${name}`);
      else folders.set(name.slice(0, at), [...(folders.get(name.slice(0, at)) ?? []), [name.slice(at + 1), entry]]);
    }
    for (const [folder, inside] of folders) lines.push(`040000 tree ${await treeOf(inside)}\t${folder}`);
    let tree = '';
    await git.feed(['mktree', '--missing'], lines.map(line => `${line}\n`).join(''), chunk => void (tree += chunk.toString()));
    return tree.trim();
  };
  const tree = await treeOf([...entries]);
  const commit = (await git.text(['commit-tree', tree, ...(before === '' ? [] : ['-p', before]), '-m', 'Change files'], { author: AUTHOR })).trim();
  await git.text(['update-ref', `refs/heads/${branch}`, commit]);
  return commit;
}
