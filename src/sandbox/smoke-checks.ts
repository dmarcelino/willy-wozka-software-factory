import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../../pins.json';
import { Archon } from '../archon.ts';
import { exec } from '../exec.ts';
import { type Attempt, expectBlocked, networkLog } from '../expect-blocked.ts';
import { archonProgram, claudeProgram, layoutOf, prepareHome, replaceLink } from '../layout.ts';
import type { SmokeCheck } from '../smoke-test.ts';
import { approve } from '../state/approvals.ts';
import { openStore, type Store } from '../state/store.ts';
import { recordTicket } from '../state/tickets.ts';
import { Upstream } from '../worktree/smoke-checks.ts';
import { NoImage, type SandboxDriver } from './driver.ts';
import { EXTRAS_FILE } from './extras.ts';
import { SbxDriver } from './sbx-driver.ts';
import { findPlace, type OpenSandbox, openTicket, type SandboxOptions, useSandbox } from './ticket-sandbox.ts';

// Both use a sandbox made as for a ticket, from a small repo in the scratch folder. They use no model.

const REPO = 'github.com/example/smoke-test';
const TICKET = { tracker: REPO, key: '1' };
const REGISTRY = 'registry.npmjs.org';
/** A registry without a stack, so that no tool has to be installed. */
const EXTRAS = `sites:\n  - ${REGISTRY}\n`;

/** The check could not be made on this machine, which says nothing about the version under test. */
export class NotRun extends Error {}

/** A factory of its own in the scratch folder, with one ticket and its sandbox. */
export class TicketPlace {
  private constructor(
    private readonly options: SandboxOptions,
    private readonly sbx: string,
    private readonly store: Store,
    private readonly release: string,
    readonly name: string,
    readonly folder: string
  ) {}

  get driver(): SandboxDriver {
    return this.options.driver;
  }

  /** Throws a `NotRun` when this machine has no sandbox for a ticket. */
  static async make({ sbx, scratch, release, name, signal }: { sbx: string; scratch: string; release: string; name: string; signal: AbortSignal }): Promise<TicketPlace> {
    const place = join(scratch, 'ticket');
    const layout = layoutOf(join(place, 'factory'));
    mkdirSync(layout.home, { recursive: true });
    replaceLink(layout.current, release);
    await prepareHome(layout);
    const upstream = await Upstream.make(join(place, 'upstream'), { 'file.txt': 'one\n', [EXTRAS_FILE]: EXTRAS });
    const driver = new SbxDriver({ program: sbx });
    await driver.assertReady().catch((error: Error) => {
      throw new NotRun(error.message);
    });
    const store = openStore(layout);
    try {
      recordTicket(store, TICKET);
      approve(store, REPO, 'sandbox', createHash('sha256').update(EXTRAS).digest('hex'));
      const remote = () => ({ url: upstream.url, lfsUrl: `${upstream.url}/lfs`, protocol: 'file' as const });
      const options: SandboxOptions = { layout, store, driver, remote, sandboxName: name };
      const { folder } = await openTicket({ ...options, signal }, TICKET, { repo: REPO, title: 'Smoke test' });
      return new TicketPlace(options, sbx, store, release, name, folder);
    } catch (error) {
      store.close();
      if (error instanceof NoImage) throw new NotRun(error.message);
      // A sandbox that did not pass its first test is still there.
      await driver.remove(name).catch((left: Error) => {
        throw new Error(`${(error as Error).message}\n${left.message}`);
      });
      throw error;
    }
  }

  /** Uses the sandbox as a step does. */
  use<T>(signal: AbortSignal, work: (box: OpenSandbox) => Promise<T>): Promise<T> {
    return useSandbox({ ...this.options, signal }, findPlace(this.options, this.folder)!, work);
  }

  expectBlocked(attempts: readonly Attempt[], signal: AbortSignal): Promise<void> {
    const box = {
      exec: (command: readonly string[], timeoutMs: number, signal?: AbortSignal) => this.driver.exec(this.name, command, { timeoutMs, signal }),
      log: (signal?: AbortSignal) => networkLog(this.sbx, this.name, signal),
    };
    return expectBlocked(box, attempts, signal);
  }

  /** How often something tried to reach the registry through the proxy and was refused. */
  async refused(signal: AbortSignal): Promise<number> {
    const log = await networkLog(this.sbx, this.name, signal);
    return log.filter(({ allowed, via, host }) => !allowed && via === 'forward' && host === `${REGISTRY}:443`).reduce((sum, { count }) => sum + count, 0);
  }

  /** Starts Claude Code as Archon does. */
  claude(args: readonly string[], signal: AbortSignal) {
    const { layout } = this.options;
    const claude = claudeProgram(layout);
    const archon = new Archon({ program: archonProgram(this.release), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude, sbx: this.sbx });
    return exec(claude, args, { cwd: this.folder, env: archon.environment(), timeoutMs: 120_000, signal });
  }

  async remove(): Promise<void> {
    this.store.close();
    await this.driver.remove(this.name);
  }
}

export const agentStep: SmokeCheck = {
  name: 'agent step',
  // With the download of the image.
  timeoutMs: 12 * 60_000,
  needsSandbox: 'ticket',
  async run({ ticket, signal }) {
    const at = await ticket();
    const started = async () => {
      const { code, stdout, stderr } = await at.claude(['--version'], signal);
      if (code !== 0) throw new Error(`Claude Code did not start in the sandbox of a ticket.\n${stdout}${stderr}`);
      return stdout.trim();
    };
    const version = await started();
    if (version.split(' ')[0] !== pins.claude.version) throw new Error(`Claude Code should report ${pins.claude.version}. It answered:\n${version}`);

    // The same version could be installed on this machine. Only the sandbox has this one.
    const known = randomBytes(16).toString('hex');
    const script = 'mkdir -p "$HOME/.local/bin" && cd "$HOME/.local/bin" && rm -f claude && printf "#!/bin/sh\\necho %s\\n" "$1" > claude && chmod 755 claude';
    const replaced = await at.use(signal, box => at.driver.exec(box.name, ['sh', '-c', script, 'sh', known], { signal }));
    if (replaced.code !== 0) throw new Error(`The program in the sandbox could not be replaced, so it was not tested where Claude Code runs.\n${replaced.stderr}`);
    const answer = await started();
    if (answer !== known) throw new Error(`What Archon starts in the place of Claude Code did not run in the sandbox of the ticket. It answered:\n${answer}`);
  },
};

/** Writes another address into the `.git` file on the host, past the one that hides it. */
const CHANGE = `import ctypes, os, sys
again = '/tmp/wozka-again'
os.makedirs(again, exist_ok=True)
if ctypes.CDLL(None, use_errno=True).mount(os.getcwd().encode(), again.encode(), None, 4096, None): sys.exit(os.strerror(ctypes.get_errno()))
with open(again + '/.git', 'w') as file: file.write(sys.argv[1])
`;

export const ticketSandbox: SmokeCheck = {
  name: 'ticket sandbox',
  timeoutMs: 12 * 60_000,
  needsSandbox: 'ticket',
  async run({ ticket, signal }) {
    const at = await ticket();
    const file = join(at.folder, '.git');
    const right = readFileSync(file, 'utf8');
    const planted = 'gitdir: /planted-by-the-smoke-test\n';
    let changed = false;
    const failure = await at
      .use(signal, async ({ name }) => {
        await at.expectBlocked(['api.anthropic.com', REGISTRY].map(host => ({ url: `https://${host}/`, logged: `${host}:443`, pastProxyOnly: true })), signal);
        const before = await at.refused(signal);
        const script = 'for method in GET POST PUT; do curl -s -m 15 -o /dev/null -w "$method=%{http_code}\\n" -X "$method" "$1"; done';
        const { stdout, stderr } = await at.driver.exec(name, ['sh', '-c', script, 'sh', `https://${REGISTRY}/-/ping`], { timeoutMs: 60_000, signal });
        const [, read, ...sent] = /^GET=(\d{3})\nPOST=(\d{3})\nPUT=(\d{3})\n$/.exec(stdout) ?? [];
        if (read === undefined) throw new Error(`Connecting to a registry did not work as expected, so nothing was tested.\n${stdout}${stderr}`);
        if (read === '403') throw new Error(`A program in the sandbox of a ticket cannot read from ${REGISTRY}`);
        if (sent.some(code => code !== '403')) throw new Error(`A program in the sandbox of a ticket could send to ${REGISTRY}:\n${stdout}`);
        if ((await at.refused(signal)) < before + sent.length) throw new Error(`sbx logged no blocked attempt to send to ${REGISTRY}, so this was not tested`);

        await at.driver.exec(name, ['sudo', '-n', 'python3', '-c', CHANGE, planted], { signal });
        changed = readFileSync(file, 'utf8') === planted;
      })
      .then(() => undefined, (error: Error) => error);
    const restored = readFileSync(file, 'utf8') === right;
    if (changed && !restored) throw new Error('A program with root in a sandbox changed the .git file of the worktree on this machine, and it was not restored');
    if (changed && failure === undefined) throw new Error('A program with root in a sandbox changed the .git file of the worktree on this machine, and the step did not fail');
    if (changed) return;
    throw failure ?? new Error('The .git file of the worktree could not be changed from the sandbox, so it was not tested whether that is seen');
  },
};
