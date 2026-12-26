// One small ticket from its trigger to its end: docs/testing.md, "The run with every part real". `ticket.test.ts` gives it
// the real parts, and test/real-ticket.test.ts the stand-ins. It works in a factory folder of its own, touches only what it
// made, and removes that again, or names what is left.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { isCheckSandboxName, removeSandbox } from '../src/check-sandbox.ts';
import { look } from '../src/ci/read.ts';
import { projectAt, readMachineConfig } from '../src/config/machine.ts';
import type { TicketStatus } from '../src/control/status.ts';
import { CredentialFiles } from '../src/credentials/file.ts';
import { type CredentialStore, credentialStore } from '../src/credentials/store.ts';
import { exec, findProgram, SYSTEM_PATH } from '../src/exec.ts';
import { type Account, ask, GitHub, GitHubError } from '../src/github/api.ts';
import { GITHUB_TOKEN, noToken, storedTokens, type Tokens } from '../src/github/token.ts';
import { type Layout, layoutOf, resolveHome } from '../src/layout.ts';
import { archonPackageFile, factoryFile, sessionOf } from '../src/platform.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { prefixOf } from '../src/sandbox/ticket-sandbox.ts';
import { findSbx, runSbx } from '../src/sbx.ts';
import { SMOKE_TEST_TIMEOUT_MS } from '../src/transition.ts';
import { checkedRepo, ticketBranch, ticketFolder } from '../src/worktree/names.ts';

type Env = Readonly<Record<string, string | undefined>>;

/** What only tests with the stand-ins give in the place of the real thing. */
export interface Elsewhere {
  tokens?: Tokens | undefined;
  address?: string | undefined;
}

/** Everything the run needs, looked at. */
export interface Ready extends Elsewhere {
  env: Env;
  repo: string;
  /** The folder with the files of the release. */
  release: string;
  sbx: string;
  /** Whose token it is: the issue is assigned to them. */
  developer: Account;
  gitHub: GitHub;
  tokens: Tokens;
}

/** Looks at everything the run needs, and throws one error that names all that is missing. Only reads. */
export async function readyFor(env: Env, elsewhere: Elsewhere = {}): Promise<Ready> {
  const missing: string[] = [];
  const release = env.WOZKA_SANDBOX_RELEASE ?? '';
  if (!isAbsolute(release)) missing.push('Set WOZKA_SANDBOX_RELEASE to the full path of a folder with the files of a release.');
  else {
    const absent = ['install.sh', 'version.txt', 'checksums.txt', factoryFile(), archonPackageFile()].filter(file => !existsSync(join(release, file)));
    if (absent.length > 0) missing.push(`The folder WOZKA_SANDBOX_RELEASE names has no ${absent.join(', ')}.`);
  }
  if (env.WOZKA_TEST_MODEL !== '1') missing.push('Set WOZKA_TEST_MODEL=1 to agree that it uses your Claude plan.');

  const sbx = findSbx(env.PATH);
  await new SbxDriver({ program: sbx }).assertReady().catch((error: Error) => missing.push(error.message));

  const tokens = elsewhere.tokens ?? storedTokens(credentialStore(layoutOf(resolveHome(env)), env));
  const named = env.WOZKA_TEST_GITHUB ?? '';
  let found: Pick<Ready, 'repo' | 'gitHub' | 'developer'> | undefined;
  if (!isRepo(named)) missing.push('Set WOZKA_TEST_GITHUB to a repo made for tests, such as github.com/acme/factory-tests.');
  else {
    missing.push(...watchedBy(env, named));
    const gitHub = new GitHub({ repo: named, tokens, address: elsewhere.address });
    try {
      if ((await tokens(named)) === undefined) throw noToken(named, tokens.note?.());
      await gitHub.checkToken();
      found = { repo: named, gitHub, developer: await gitHub.tokenOwner() };
      const { findings, root } = await look(gitHub, named);
      if (root.entries.length === 0) missing.push(`${named} is empty. Push a first commit with a file.`);
      if (findings.length > 0) missing.push(`The CI of ${named} gives secrets to code that nobody read, so the factory starts no run there: docs/github.md, "Secrets in CI".`);
    } catch (error) {
      missing.push((error as Error).message);
    }
  }
  if (missing.length > 0 || sbx === undefined || found === undefined) throw new Error(`The run with every part real cannot start, and nothing was made:\n${missing.map(line => `- ${line}`).join('\n')}`);
  return { ...found, env, release, sbx, tokens, address: elsewhere.address };
}

const isRepo = (name: string): boolean => {
  try {
    return checkedRepo(name) !== '';
  } catch {
    return false;
  }
};

/** Why the developer's own factory could take the ticket too: the one of WOZKA_HOME, that of the `wozka` on the PATH, and the usual one. */
function watchedBy(env: Env, repo: string): string[] {
  const installed = findProgram('wozka', env.PATH);
  // An installed program knows its factory by where it is, also without WOZKA_HOME.
  const homes = new Set([resolveHome(env), ...(installed === undefined ? [] : [resolveHome({ HOME: env.HOME }, installed)]), ...(env.HOME === undefined ? [] : [join(env.HOME, '.wozka')])]);
  return [...homes].flatMap(home => {
    const { config } = layoutOf(home);
    if (!existsSync(config)) return [];
    try {
      return projectAt(readMachineConfig(config), repo) === undefined ? [] : [`Your own factory watches ${repo}: ${config} names it. Take another repo, or take it out there.`];
    } catch (error) {
      return [`Whether your own factory watches ${repo} is not known. ${(error as Error).message}`];
    }
  });
}

export interface Trying {
  /** Makes `layout` a factory. Returns its program `wozka`. */
  install: (ready: Ready, layout: Layout, signal?: AbortSignal) => Promise<string>;
  say: (line: string) => void;
  /** Ends the run early, and cleans up. */
  signal?: AbortSignal | undefined;
  /** How long to wait between two looks, for the pull request, for the end of the ticket, and for `wozka watch` to end. */
  askMs?: number;
  limitMs?: number;
  endMs?: number;
  stopMs?: number;
}

const MINUTE = 60_000;
/** More than the factory gives its own checks, so that it ends them itself and removes their sandbox. */
export const INSTALL_LIMIT_MS = SMOKE_TEST_TIMEOUT_MS + 5 * MINUTE;

/** The longest wait that GitHub may ask for. */
const WAIT_LIMIT_MS = 5 * MINUTE;

/** The environment of the factory's program. The real HOME, because sbx has its service and its sign-in there. */
const envOf = ({ env, sbx }: Pick<Ready, 'env' | 'sbx'>, home: string): Record<string, string> => ({
  ...sessionOf(env), HOME: env.HOME!, PATH: `${SYSTEM_PATH}:${dirname(sbx)}`, WOZKA_HOME: home,
});

/** Installs the release as a user does, and lets the new factory find the token. */
export async function installRelease(ready: Ready, layout: Layout, signal?: AbortSignal): Promise<string> {
  const env = { ...envOf(ready, layout.home), WOZKA_RELEASE_URL: ready.release };
  const { code, stdout, stderr, timedOut } = await exec('/bin/bash', [join(ready.release, 'install.sh')], { cwd: '/', env, timeoutMs: INSTALL_LIMIT_MS, graceMs: MINUTE, signal });
  if (code !== 0) throw new Error(`The release could not be installed${timedOut ? `: it was ended after ${Math.round(INSTALL_LIMIT_MS / MINUTE)} minutes, or on request` : ''}:\n${stdout}${stderr}`);
  await giveToken(ready, layout);
  return join(layout.bin, 'wozka');
}

/**
 * Lets the new factory find the token. It does already, unless the developer's is in a file of their own factory, as on
 * Linux without a keyring. Then it goes in a file of the new one, and never in the keyring, which is the developer's.
 */
export async function giveToken({ env, repo, tokens }: Pick<Ready, 'env' | 'repo' | 'tokens'>, layout: Layout, own: CredentialStore = credentialStore(layout, env)): Promise<void> {
  // A locked keyring throws, and does not matter when the token is in a file.
  const found = await storedTokens(own)(repo).catch(() => undefined);
  if (found === undefined) new CredentialFiles(layout.credentials).write(GITHUB_TOKEN.service, GITHUB_TOKEN.account(repo)!, (await tokens(repo))!, GITHUB_TOKEN.what(repo));
}

/** The one line that the ticket asks for, and the file. */
const wishOf = (word: string) => ({ path: `real-run/${word}.txt`, line: `The word of this run is ${word}.` });

/** Takes the ticket from its trigger to its end. Throws with what went wrong and what is left. */
export async function tryTicket(ready: Ready, { install, say, signal, askMs = 15_000, limitMs = 60 * MINUTE, endMs = 10 * MINUTE, stopMs = 3 * MINUTE }: Trying): Promise<void> {
  const { repo, gitHub, sbx, developer } = ready;
  const word = randomBytes(6).toString('hex');
  const label = `wozka-real-${word}`;
  const { path, line } = wishOf(word);
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'wozka-real-')));
  const layout = layoutOf(join(folder, 'factory'));
  const log = join(folder, 'watch.log');
  const env = envOf(ready, layout.home);
  let program: string | undefined;
  let watcher: ChildProcess | undefined;
  let issue: number | undefined;
  /** The title of an issue that GitHub may have made, when that is not known. */
  let perhaps: string | undefined;
  let sandboxesBefore: string[] = [];

  /** Waits, but not once the run is stopped. */
  const pause = async (ms: number) => {
    for (const deadline = Date.now() + ms; !signal?.aborted && Date.now() < deadline; ) await Bun.sleep(Math.min(100, ms));
    if (signal?.aborted) throw new Error('It was stopped.');
  };
  /** Repeats what does the same twice when GitHub gave no answer, asked to wait or had a fault of its own. Never used to make an issue. */
  const again = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let tries = 1; ; tries++) {
      try {
        return await work();
      } catch (error) {
        if (!(error instanceof GitHubError) || !error.sent || tries === 4) throw error;
        const wait = error.waitUntil === undefined ? 0 : error.waitUntil - Date.now();
        const passing = error.waitUntil !== undefined || error.status === undefined || error.status >= 500;
        if (!passing || wait > WAIT_LIMIT_MS) throw error;
        await Bun.sleep(Math.max(wait, 0) + Math.min(askMs, 5_000) * tries);
      }
    }
  };
  const call = async (method: 'GET' | 'POST' | 'DELETE', below: string, what: string, more: { body?: Record<string, unknown>; accept?: number[] } = {}): Promise<unknown> =>
    (await ask({ method, path: `/repos/${repo.slice('github.com/'.length)}${below}`, what, token: (await ready.tokens(repo))!, address: ready.address, hint: () => '', ...more })).answer;
  const wozka = (...args: string[]) => exec(program!, args, { cwd: folder, env, timeoutMs: 2 * MINUTE });
  /** What `wozka status` says of the ticket. Undefined while the factory does not know it. */
  const statusOf = async (): Promise<TicketStatus | undefined> => {
    if (issue === undefined || program === undefined) return undefined;
    const { code, stdout } = await wozka('status', String(issue), '--json');
    return code === 0 ? (JSON.parse(stdout) as TicketStatus) : undefined;
  };
  const isOver = () => watcher === undefined || watcher.exitCode !== null || watcher.signalCode !== null;
  const said = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').slice(-15).join('\n') : '');
  /** Asks until `done` gives something. Fails when the time is over, `wozka watch` ends or the run is stopped. */
  const until = async <T>(what: string, ms: number, done: () => Promise<T | undefined>): Promise<T> => {
    const deadline = Date.now() + ms;
    for (;;) {
      if (signal?.aborted) throw new Error('It was stopped.');
      const over = isOver();
      const found = await done();
      if (found !== undefined) return found;
      if (over) throw new Error(`wozka watch ended by itself. It said last:\n${said()}`);
      if (Date.now() > deadline) throw new Error(`${what} did not come within ${Math.round(ms / MINUTE)} minutes.`);
      await Bun.sleep(askMs);
    }
  };
  /** The branches the factory made for the ticket, its spec branch included. */
  const branches = async (): Promise<string[]> => {
    const name = ticketBranch(String(issue));
    const refs = (await again(() => call('GET', `/git/matching-refs/heads/${name}`, 'Looking for the branches of the ticket'))) as { ref: string }[];
    return refs.map(({ ref }) => ref.slice('refs/heads/'.length)).filter(branch => branch === name || branch.startsWith(`${name}-`));
  };
  const everySandbox = async (): Promise<string[]> => {
    const { code, stdout, stderr } = await runSbx(sbx, ['ls', '--json']);
    if (code !== 0) throw new Error(`sbx did not list its sandboxes: ${stderr.trim()}`);
    return (JSON.parse(stdout) as { name: string }[]).map(({ name }) => name);
  };
  /** Those of this run's factory alone. */
  const sandboxes = async (): Promise<string[]> => (await everySandbox()).filter(name => name.startsWith(prefixOf(layout)));
  const pullOf = (number: number) => again(() => gitHub.pullRequest(number));

  async function fromTriggerToEnd(): Promise<void> {
    sandboxesBefore = await everySandbox();
    program = await install(ready, layout, signal);
    if (signal?.aborted) throw new Error('It was stopped.');
    writeFileSync(layout.config, [
      'projects:', `  - repo: ${repo}`, `trigger: { label: ${label} }`, 'budget: { runs: 10 }', 'author: { name: Factory test, email: factory-test@acme.example }', '',
    ].join('\n'), { mode: 0o600 });
    // The first pass only sets where reading starts, and nothing says when it is over. This one ends before the issue is made.
    for (let tries = 1; ; tries++) {
      const { code, stderr } = await wozka('watch', '--once');
      // It ends well also when GitHub gave no answer or asked to wait. Then no start of the reading is kept.
      if (code === 0 && !stderr.includes('It is read again')) break;
      const wait = Date.parse(/asks to wait until (\S+?)\. It is read again then/.exec(stderr)?.[1] ?? '') - Date.now();
      if (code !== 0 || tries === 4 || wait > WAIT_LIMIT_MS) throw new Error(`The factory cannot read ${repo}:\n${stderr}`);
      await pause(Math.max(wait, 0) + askMs);
    }
    const out = openSync(log, 'a', 0o600);
    // Not in the group of this process: a second Ctrl-C would end it at once, with its runs left behind. `stopWatcher` ends it.
    watcher = spawn(program, ['watch'], { cwd: folder, env, stdio: ['ignore', out, out], detached: true });
    closeSync(out);
    await new Promise<void>((resolve, reject) => void watcher!.once('spawn', resolve).once('error', reject));
    await until('The start of wozka watch', 2 * MINUTE, async () => ((JSON.parse((await wozka('status', '--json')).stdout) as { watching: boolean }).watching ? true : undefined));

    const title = `Add the file ${path}`;
    const body = `Add one new file, \`${path}\`, with exactly this one line:\n\n\`\`\`\n${line}\n\`\`\`\n\nChange no other file. Nothing uses the file, so it needs no test and no documentation.\n\nMade by the factory's run with every part real. It is closed by the same run.`;
    issue = await makeIssue(title, body);
    say(`Issue #${issue}, with the label ${label}`);
    await again(() => call('POST', `/issues/${issue}/labels`, 'Labelling the issue', { body: { labels: [label] } }));
    await again(() => call('POST', `/issues/${issue}/assignees`, 'Assigning the issue', { body: { assignees: [developer.login] } }));

    let before: string | undefined;
    const deadline = Date.now() + limitMs;
    const done = await until('A pull request that is ready for review', limitMs, async () => {
      const status = await statusOf();
      if (status === undefined) return undefined;
      const { now, soon } = problemOf(status, deadline);
      // The second kind can be true for a moment between two steps, so it has to be there twice.
      if (now !== undefined || (soon !== undefined && soon === before)) throw new Error(now ?? soon);
      before = soon;
      // The ticket is in review a moment before its run has ended. Closed then, the run would be cancelled.
      return status.stage === 'review' && status.runs.at(-1)?.state === 'succeeded' ? status : undefined;
    });
    if (chosenBy(done.runs) === undefined) throw new Error('A pull request is open, but no triage chose the workflow.');
    await checkPull(done);

    await again(() => gitHub.closeIssue(issue!));
    say('The pull request holds what the issue asked for. The issue is closed');
    await until('The end of the ticket', endMs, async () => ((await statusOf())?.stage === 'ended' ? true : undefined));
    // GitHub can show a deleted branch for a moment longer.
    let left = await leftOfTicket(done);
    for (let looks = 1; left.length > 0 && looks < 4 && !signal?.aborted; looks++) {
      await Bun.sleep(askMs);
      left = await leftOfTicket(done);
    }
    if (left.length > 0) throw new Error(`The ticket ended, and the factory left ${left.join(', ')}.`);
  }

  /** Makes the issue. When GitHub's answer was lost, looks for it by its title, which holds the word of this run. */
  async function makeIssue(title: string, body: string): Promise<number> {
    try {
      return ((await call('POST', '/issues', `Making the issue "${title}"`, { body: { title, body } })) as { number: number }).number;
    } catch (error) {
      if (error instanceof GitHubError && error.refused) throw error;
      perhaps = title;
      for (let looks = 0; looks < 4; looks++) {
        await Bun.sleep(askMs);
        const latest = (await again(() => call('GET', '/issues?state=open&sort=created&direction=desc&per_page=30', 'Looking for the issue'))) as { number: number; title: string }[];
        const found = latest.find(one => one.title === title);
        if (found === undefined) continue;
        perhaps = undefined;
        return found.number;
      }
      throw error;
    }
  }

  /** The one pull request holds the one line in the one file, and nothing else. */
  async function checkPull({ pullRequests }: TicketStatus): Promise<void> {
    const open = pullRequests.filter(its => its.open);
    if (open.length !== 1) throw new Error(`The ticket is in review with ${open.length} open pull requests.`);
    const number = numberOf(open[0]!.address);
    const pull = (await pullOf(number)) as { state?: string; head?: { ref?: string } };
    if (pull.state !== 'open' || !(await branches()).includes(pull.head?.ref ?? '')) throw new Error(`Pull request #${number} is not open, or not from a branch of the factory for this ticket.`);
    const listed = await again(() => gitHub.list(`/pulls/${number}/files?per_page=100`));
    const files = (listed.modified ? listed.items : []) as { filename: string; status: string; patch?: string }[];
    const others = files.map(({ filename }) => filename).filter(name => name !== path);
    if (others.length > 0) throw new Error(`Pull request #${number} changes more than it was asked: ${others.join(', ')}.`);
    const added = files[0]?.patch?.split('\n').filter(text => /^[-+]/.test(text));
    if (files[0]?.status !== 'added' || added?.length !== 1 || added[0] !== `+${line}`) throw new Error(`Pull request #${number} does not hold the line that was asked for, alone in the new file ${path}.`);
  }

  /** What the factory should have removed or closed with the ticket. */
  async function leftOfTicket({ pullRequests }: TicketStatus): Promise<string[]> {
    const left = (await branches()).map(branch => `the branch ${branch}`);
    for (const { address } of pullRequests) if ((await pullOf(numberOf(address))).state !== 'closed') left.push(`the pull request ${address} open`);
    if (existsSync(join(layout.worktrees, ticketFolder({ tracker: repo, key: String(issue) })))) left.push('the worktree');
    left.push(...(await sandboxes()).map(name => `the sandbox ${name}`));
    return left;
  }

  /** Ends and removes what is still there. Returns what it could not. */
  async function cleanUp(pulls: readonly number[]): Promise<string[]> {
    const left: string[] = perhaps === undefined ? [] : [`perhaps an open issue "${perhaps}"`];
    const removing = async (what: string, work: () => Promise<unknown>) => void (await work().catch((error: Error) => left.push(`${what} (${error.message})`)));
    if (issue !== undefined) {
      await removing(`the open issue #${issue}`, () => again(() => gitHub.closeIssue(issue!)));
      // The factory ends the run and the ticket itself, as for any issue that is closed.
      const deadline = Date.now() + endMs;
      while (!isOver() && Date.now() < deadline && !['ended', undefined].includes((await statusOf().catch(() => undefined))?.stage)) await Bun.sleep(Math.min(askMs, 5_000));
    }
    await removing(`wozka watch, process ${watcher?.pid}`, stopWatcher);
    await removing('programs of the factory', endPrograms);
    if (issue !== undefined) {
      for (const number of pulls) {
        await removing(`the open pull request #${number}`, async () => {
          if ((await pullOf(number)).state !== 'closed') await again(() => gitHub.closePullRequest(number));
        });
      }
      await removing('the branches of the ticket', async () => {
        const base = await again(() => gitHub.defaultBranch());
        for (const branch of await branches()) {
          await removing(`the open pull request of ${branch}`, async () => {
            const open = await again(() => gitHub.openPullRequest(branch, base));
            if (open !== undefined) await again(() => gitHub.closePullRequest(open.number));
          });
          await removing(`the branch ${branch}`, async () => {
            const deleted = await again(() => gitHub.deleteBranch(branch));
            if (deleted.result === 'stays') throw new Error(deleted.reason);
          });
        }
      });
      await removing(`the label ${label}`, () => again(() => call('DELETE', `/labels/${label}`, `Deleting the label ${label}`, { accept: [404] })));
    }
    if (program === undefined) {
      // Another smoke test of the developer has a sandbox with such a name too, so it is only named.
      await removing('sandboxes of the installation', async () => {
        for (const name of await everySandbox()) if (isCheckSandboxName(name) && !sandboxesBefore.includes(name)) left.push(`the sandbox ${name}, when it is of this installation`);
      });
    } else {
      await removing('sandboxes', async () => {
        for (const name of await sandboxes()) await removing(`the sandbox ${name}`, () => removeSandbox(sbx, name));
      });
    }
    if (isOver()) await removing(`the folder ${folder}`, async () => rmSync(folder, { recursive: true, force: true }));
    else left.push(`the folder ${folder}`);
    return left;
  }

  /** The programs of this run's factory that still run, by what they were started from. `group` for the first of a group. */
  function programs(): { pid: number; group: boolean }[] {
    const { stdout } = Bun.spawnSync(['/bin/ps', '-axww', '-o', 'pid=,pgid=,command='], { env: {}, stdout: 'pipe', stderr: 'ignore' });
    const own = [layout.bin, layout.current, layout.releases].map(place => `${place}/`);
    return stdout.toString().split('\n').flatMap(line => {
      const [, pid, group, command = ''] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
      return own.some(place => command.includes(place)) ? [{ pid: Number(pid), group: pid === group }] : [];
    });
  }

  /** Ends what a watcher that crashed or was ended at once left: Archon's runs have process groups of their own. */
  async function endPrograms(): Promise<void> {
    for (const [name, ms] of [['SIGINT', 30_000], ['SIGKILL', 5_000]] as const) {
      for (const { pid, group } of programs()) {
        try {
          process.kill(group ? -pid : pid, name);
        } catch {
          // It has ended.
        }
      }
      for (const deadline = Date.now() + ms; programs().length > 0 && Date.now() < deadline; ) await Bun.sleep(200);
    }
    const alive = programs().map(({ pid }) => pid);
    if (alive.length > 0) throw new Error(`they did not end: process ${alive.join(', ')}`);
  }

  async function stopWatcher(): Promise<void> {
    // The first signal ends the runs and waits for them, the second ends it at once.
    for (const ms of [stopMs, 10_000]) {
      if (isOver()) return;
      watcher!.kill('SIGINT');
      for (const deadline = Date.now() + ms; !isOver() && Date.now() < deadline; ) await Bun.sleep(100);
    }
    if (!isOver()) throw new Error('it did not end');
  }

  /** Copies to `kept` what helps to find the reason, before the factory removes it with the ticket. */
  function keepLogs(kept: string): void {
    if (existsSync(log)) cpSync(log, join(kept, 'watch.log'));
    const workspaces = join(layout.archonHome, 'workspaces');
    for (const owner of existsSync(workspaces) ? readdirSync(workspaces) : []) {
      for (const project of readdirSync(join(workspaces, owner))) {
        const logs = join(workspaces, owner, project, 'logs');
        if (existsSync(logs)) cpSync(logs, join(kept, project), { recursive: true });
      }
    }
  }

  const problems: string[] = [];
  let last: TicketStatus | undefined;
  try {
    await fromTriggerToEnd();
  } catch (error) {
    problems.push((error as Error).message);
    last = await statusOf().catch(() => undefined);
    const run = last?.runs.at(-1);
    if (last !== undefined) problems.push(`The ticket is in ${last.stage}. ${run === undefined ? 'It had no run.' : `Its last run is run ${run.id}, ${run.workflow}, which ${run.result}.`}`);
    if (program !== undefined) {
      // The watcher still runs and removes files. Whatever goes wrong here, the clean-up has to follow.
      try {
        const kept = mkdtempSync(join(tmpdir(), 'wozka-real-log-'));
        problems.push(`The logs are in ${kept}. Remove that folder when you have read them.`);
        keepLogs(kept);
      } catch (error) {
        problems.push(`Not all logs could be kept: ${(error as Error).message}`);
      }
    }
  }
  last ??= await statusOf().catch(() => undefined);
  if (last !== undefined) for (const text of usedBy(last)) say(text);
  const left = await cleanUp(last?.pullRequests.map(({ address }) => numberOf(address)) ?? []);
  if (left.length > 0) problems.push(`Not cleaned up in ${repo} and on this machine: ${left.join(', ')}.`);
  if (problems.length > 0) throw new Error(problems.join('\n'));
}

const numberOf = (address: string): number => Number(address.split('/').at(-1));

/**
 * Why the ticket does not come to a pull request by itself before `deadline`. `now` is certain; `soon` can be true for a
 * moment. A run that a limit of the plan interrupted is no failure: the factory continues it, when the limit resets in time.
 */
export function problemOf({ stage, runs, pause, waitsFor }: Pick<TicketStatus, 'stage' | 'runs' | 'pause' | 'waitsFor'>, deadline: number): { now?: string; soon?: string } {
  const failed = runs.find(({ state }) => state === 'failed' || state === 'cancelled' || state === 'refused');
  if (failed !== undefined) return { now: `Run ${failed.id}, ${failed.workflow}, ${failed.result}.` };
  if (stage === 'questions') return { now: 'Triage asked a question, although the issue says everything.' };
  if (stage === 'ended') return { now: 'The ticket ended before its pull request was ready for review.' };
  if (pause !== undefined) return { now: `The ticket is paused, because it had more ${pause.reason} than the limits allow.` };
  if (stage === 'review' || ['nothing', 'run', 'watch'].includes(waitsFor.for)) return {};
  if (waitsFor.for === 'limit' && waitsFor.until !== undefined && Date.parse(waitsFor.until) < deadline) return {};
  return { soon: `The ticket waits for ${waitsFor.text}${waitsFor.until === undefined ? '' : ` until ${waitsFor.until}`}, which this run cannot give.` };
}

/** What triage chose. A triage that a limit interrupted has another run after it, which chose. */
const chosenBy = (runs: TicketStatus['runs']): string | undefined => runs.find(({ workflow, state, chose }) => workflow === 'triage' && state === 'succeeded' && chose !== undefined)?.chose;

/** The workflow that triage chose, and the time and tokens of each run. */
export function usedBy({ runs }: Pick<TicketStatus, 'runs'>): string[] {
  const chosen = chosenBy(runs);
  const number = (tokens: number) => tokens.toLocaleString('en-US');
  return [
    chosen === undefined ? 'Triage chose no workflow' : `Triage chose ${chosen}`,
    ...runs.map(({ workflow, state, startedAt, endedAt, usage }) => {
      const minutes = ((endedAt === undefined ? Date.now() : Date.parse(endedAt)) - Date.parse(startedAt)) / MINUTE;
      const tokens = usage.map(({ model, input, output, cacheRead, cacheWrite }) => `${model}: ${number(input)} in, ${number(output)} out, ${number(cacheRead)} read from the cache, ${number(cacheWrite)} written to it`);
      return `${workflow} ${state} after ${minutes.toFixed(1)} minutes. Tokens: ${tokens.join('; ') || 'none recorded'}`;
    }),
  ];
}
