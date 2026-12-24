// A factory in a temporary folder with two recorded tickets of one repo, and the stand-in for sbx. For tests of the life of a sandbox.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import pins from '../pins.json';
import { exec } from '../src/exec.ts';
import { Git } from '../src/git.ts';
import { type Found, isProblem, readCommit, readContent } from '../src/guard/content.ts';
import { layoutOf } from '../src/layout.ts';
import { registriesOf } from '../src/sandbox/presets.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { endTicket, openTicket, type SandboxOptions, type TicketWish, updateTicket } from '../src/sandbox/ticket-sandbox.ts';
import { INSTALL_HOSTS } from '../src/sandbox/toolchain.ts';
import { approve } from '../src/state/approvals.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicket, type Ref } from '../src/state/tickets.ts';
import { Clone } from '../src/worktree/clone.ts';
import { cloneFolder } from '../src/worktree/names.ts';
import { AUTHOR, newUpstream } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { type SbxStandIn, standInSbx } from './stand-ins.ts';

export const REPO = 'github.com/acme/webshop';
export const TICKET: Ref = { tracker: REPO, key: '12' };
export const OTHER: Ref = { tracker: REPO, key: '13' };

const resolve = async () => ['203.0.113.1'];

export interface FactoryOptions {
  files?: Record<string, string>;
  sbx?: SbxStandIn;
}

export async function ticketFactory({ files = { 'README.md': 'example\n' }, sbx: sbxOptions = {} }: FactoryOptions = {}) {
  const upstream = await newUpstream(files);
  const sbx = standInSbx(sbxOptions);
  const layout = layoutOf(join(tempDir(), 'factory'));
  mkdirSync(layout.home);
  const store = openStore(layout);
  for (const ticket of [TICKET, OTHER]) recordTicket(store, ticket);
  const driver = new SbxDriver({ program: sbx.program, resolve });
  const remote = () => ({ url: upstream.url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' as const });
  const options: SandboxOptions = { layout, store, driver, remote };
  const folder = (ticket: Ref = TICKET) => join(layout.worktrees, ticket.tracker, ticket.key);
  const wish = (more: Partial<TicketWish> = {}): TicketWish => ({ repo: REPO, title: 'Example', ...more });
  const approved = (found: Found) => {
    if (found === undefined || isProblem(found)) throw new Error(`There is nothing to approve: ${JSON.stringify(found)}`);
    approve(store, REPO, 'archon', found.fingerprint);
  };
  return {
    /** Approves the `.archon/` of the latest base branch, or of a worktree, without the command. */
    approveBase: async () => approved(await Clone.use(layout, REPO, options, async clone => {
      await clone.fetch('main');
      return await readCommit(clone, await clone.fetched('main'), layout);
    })),
    approveWorktree: (ticket: Ref = TICKET) => approved(readContent(folder(ticket))),
    upstream, sbx, layout, store, driver, options, folder,
    open: (ticket: Ref = TICKET, more: Partial<TicketWish> = {}) => openTicket(options, ticket, wish(more)),
    update: (ticket: Ref = TICKET) => updateTicket(options, ticket, AUTHOR),
    end: (ticket: Ref = TICKET) => endTicket(options, ticket),
    record: (ticket: Ref = TICKET, kind: 'work' | 'triage' = 'work') => findSandbox(store, ticket, kind),
    name: (ticket: Ref = TICKET) => findSandbox(store, ticket, 'work')!.name,
    /** Git on a worktree, as the factory calls it. */
    git: (ticket: Ref = TICKET) => new Git(Clone.reader(layout, REPO).worktreeData(folder(ticket))!, { worktree: folder(ticket) }),
    clone: () => new Git(cloneFolder(layout, REPO)),
    gitFile: (ticket: Ref = TICKET) => readFileSync(join(folder(ticket), '.git'), 'utf8'),
    /** A call of its own process, which is killed when it comes to a step. `count` is how often it has to come there. */
    drive: (call: string, killAt = '-', more: Record<string, unknown> = {}) => {
      const json = JSON.stringify({ home: layout.home, url: upstream.url, sbx: sbx.program, ticket: TICKET, wanted: wish(), ...more });
      return exec(process.execPath, ['--no-env-file', join(import.meta.dir, 'ticket-driver.ts'), call, killAt, json], {
        cwd: '/', env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, timeoutMs: 60_000,
      });
    },
    /** Runs a command in a sandbox as an agent would, with the stand-in. */
    inside: (command: readonly string[], ticket: Ref = TICKET) => driver.exec(findSandbox(store, ticket, 'work')!.name, command),
  };
}
export type TicketFactory = Awaited<ReturnType<typeof ticketFactory>>;

/** The sites that a program in a sandbox can use, out of those it could be about. */
export async function openSites({ sbx, name }: Pick<TicketFactory, 'sbx' | 'name'>, ticket: Ref = TICKET): Promise<string[]> {
  const candidates = ['api.anthropic.com', 'api.openai.com', 'chatgpt.com', ...registriesOf(['node', 'python', 'java']).map(({ host }) => host), ...INSTALL_HOSTS, 'example.com', 'npm.acme.example', 'other.acme.example'];
  const open: string[] = [];
  for (const site of new Set(candidates)) {
    const { stdout } = await exec(sbx.program, ['policy', 'check', 'network', '--sandbox', name(ticket), '--json', site], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, timeoutMs: 20_000 });
    const { allowed, deny_kind } = JSON.parse(stdout) as { allowed: boolean; deny_kind?: string };
    if (allowed || deny_kind === 'authorization_required') open.push(site);
  }
  return open;
}

/**
 * What the installer finds on the internet: a mise that makes a program per tool which only says its name and version.
 * `sbx` goes to the stand-in, and `mise` to the options. A version that starts with 99 does not exist.
 */
export async function exampleTools(): Promise<{ web: Record<string, string>; mise: { version: string; sha256: { arm64: string; x64: string } } }> {
  const dir = tempDir();
  mkdirSync(join(dir, 'mise', 'bin'), { recursive: true });
  writeProgram(join(dir, 'mise', 'bin', 'mise'), `#!/bin/bash
tool=\${2%@*} version=\${2#*@}
place="$MISE_DATA_DIR/installs/$tool/$version"
if [ "$1" = where ]; then echo "$place"; exit; fi
[ -z "$GH_TOKEN" ] || { echo "a token is passed on"; exit 1; }
[ ! -e mise.toml ] || { echo "it runs in the repo"; exit 1; }
case "$version" in 99*) echo "$tool $version does not exist"; exit 1;; esac
mkdir -p "$place/bin" "$place/lib/security"; touch "$place/lib/security/cacerts"
program() { printf '#!/bin/sh\\n%s\\n' "$2" > "$place/bin/$1"; chmod 755 "$place/bin/$1"; }
case $tool in
  node) program node "echo v$version"
    program npm 'for last; do :; done; name=\${last%@*}; case $name in @yarnpkg*) name=yarn;; @fission-ai/openspec) name=openspec;; esac; printf "#!/bin/sh\\necho %s\\n" "\${last##*@}" > "$HOME/.local/bin/$name"; chmod 755 "$HOME/.local/bin/$name"';;
  java) program java "echo $version"; program keytool 'touch "$HOME/.wozka/trusted"';;
  maven) program mvn "echo $version";;
esac
`);
  const archive = join(dir, 'mise.tar.gz');
  const { code, stderr } = await exec('/usr/bin/tar', ['-czf', archive, '-C', dir, 'mise'], { cwd: dir, env: {}, timeoutMs: 20_000 });
  if (code !== 0) throw new Error(stderr);
  const sha256 = new Bun.CryptoHasher('sha256').update(readFileSync(archive)).digest('hex');
  const builds = [['21.0.2', '21.32.17.0'], ['21.0.13', '21.54.201.0'], ['17.0.9', '17.46.19.0']].map(([java_version, version]) => ({
    vendor: 'zulu', image_type: 'jdk', features: [], file_type: 'tar.gz', java_version, version,
  }));
  const listing = join(dir, 'java.json');
  writeFileSync(listing, JSON.stringify(builds));
  const web: Record<string, string> = {};
  for (const arch of ['arm64', 'x64']) web[`https://mise.jdx.dev/v${pins.mise.version}/mise-v${pins.mise.version}-linux-${arch}.tar.gz`] = archive;
  for (const arch of ['aarch64', 'x86_64']) web[`https://mise-java.jdx.dev/jvm/ga/linux/${arch}.json`] = listing;
  return { web, mise: { version: pins.mise.version, sha256: { arm64: sha256, x64: sha256 } } };
}

/** Writes files into a folder, with the folders they need. */
export function writeFiles(folder: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
}
