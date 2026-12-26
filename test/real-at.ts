// The run with every part real (real/run.ts) on the stand-ins: GitHub with the few more calls of the run, sbx, Archon and a
// program in the place of the installed one (test/real-main.ts). For the test files whose name starts with `real-`.
import { afterEach, expect } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Ready, readyFor, tryTicket, type Trying } from '../real/run.ts';
import { Git } from '../src/git.ts';
import { type Layout, prepareHome } from '../src/layout.ts';
import { archonPackageFile, factoryFile } from '../src/platform.ts';
import { commit, newUpstream } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { fillStandIn } from './releases.ts';
import { standInGitHub, type StandInGitHub, TOKEN } from './stand-in-github.ts';
import { type SbxStandIn, standInSbx } from './stand-ins.ts';

export const REPO = 'github.com/acme/factory-tests';
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** The calls of real/run.ts that the factory never makes. Each is one of GitHub's documented ones. */
function withTheCallsOfTheRun(gitHub: StandInGitHub, labels: Set<string>): void {
  gitHub.intercept = async (request, text) => {
    const { pathname } = new URL(request.url);
    const call = `${request.method} ${pathname.slice(`/api/repos/${REPO.slice('github.com/'.length)}`.length)}`;
    const body = text === '' || !text.startsWith('{') ? {} : (JSON.parse(text) as Record<string, any>);
    if (request.headers.get('authorization') !== `Bearer ${TOKEN}`) return undefined;
    if (call === 'POST /issues') return Response.json(gitHub.act.issue({ title: body.title, body: body.body, by: 'ana' }), { status: 201 });
    if (call === 'GET /issues') return Response.json([...gitHub.issues].reverse().map(({ number, title, state }) => ({ number, title, state })));
    const labelling = /^POST \/issues\/(\d+)\/labels$/.exec(call);
    if (labelling !== null) {
      for (const label of body.labels as string[]) {
        labels.add(label);
        gitHub.act.label(Number(labelling[1]), label, 'ana');
      }
      return Response.json([]);
    }
    const assigning = /^POST \/issues\/(\d+)\/assignees$/.exec(call);
    if (assigning !== null) {
      for (const login of body.assignees as string[]) gitHub.act.assign(Number(assigning[1]), login, 'ana');
      return Response.json({}, { status: 201 });
    }
    const branches = /^GET \/git\/matching-refs\/(heads\/.+)$/.exec(call);
    if (branches !== null) return Response.json((await gitHub.git.text(['for-each-ref', '--format=%(refname)'])).split('\n').filter(ref => ref.startsWith(`refs/${branches[1]}`)).map(ref => ({ ref })));
    const changed = /^GET \/pulls\/(\d+)\/files$/.exec(call);
    if (changed !== null) {
      const { head, base } = gitHub.pulls.find(({ number }) => number === Number(changed[1]))!;
      const range = `refs/heads/${base}...refs/heads/${head}`;
      const names = (await gitHub.git.text(['diff', '--name-status', '--no-renames', range])).trim().split('\n').filter(line => line !== '');
      return Response.json(await Promise.all(names.map(async line => {
        const [status, filename] = line.split('\t') as [string, string];
        const patch = (await gitHub.git.text(['diff', range, '--', filename])).split('\n').slice(4).join('\n').trimEnd();
        return { filename, status: { A: 'added', D: 'removed' }[status] ?? 'modified', patch: patch.slice(patch.indexOf('@@')) };
      })));
    }
    const label = /^DELETE \/labels\/(.+)$/.exec(call);
    if (label !== null) return labels.delete(decodeURIComponent(label[1]!)) ? new Response(null, { status: 204 }) : Response.json({ message: 'Not Found' }, { status: 404 });
    return undefined;
  };
}

/** GitHub with the repo for tests, sbx, and the environment of the developer. */
export async function machine({ sbx: change = {}, watches = 'github.com/acme/webshop', isAdmin = false, isEmpty = false }: { sbx?: SbxStandIn; watches?: string; isAdmin?: boolean; isEmpty?: boolean } = {}) {
  const gitHub = await standInGitHub({ repo: REPO, isAdmin });
  stops.push(gitHub.stop);
  const upstream = await newUpstream();
  const publish = () => new Git(join(upstream.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', '--force', gitHub.dir, 'HEAD:refs/heads/main']);
  if (!isEmpty) await publish();
  const labels = new Set<string>();
  withTheCallsOfTheRun(gitHub, labels);
  const sbx = standInSbx(change);
  const [home, release] = [tempDir(), tempDir()];
  mkdirSync(join(home, '.wozka'), { mode: 0o700 });
  writeFileSync(join(home, '.wozka', 'config.yaml'), `projects:\n  - repo: ${watches}\n`, { mode: 0o600 });
  for (const file of ['install.sh', 'version.txt', 'checksums.txt', factoryFile(), archonPackageFile()]) writeFileSync(join(release, file), '');
  const env: Record<string, string> = { HOME: home, PATH: sbx.dir, WOZKA_TEST_GITHUB: REPO, WOZKA_TEST_MODEL: '1', WOZKA_SANDBOX_RELEASE: release };
  return { gitHub, labels, sbx, env, home, release, put: async (files: Record<string, string>) => (await commit(upstream.dir, files), await publish()), elsewhere: { tokens: async () => TOKEN, address: gitHub.address } };
}
export type Machine = Awaited<ReturnType<typeof machine>>;

/**
 * The steps of `trivial`, as test/default-workflows.test.ts has them. `change` is what the agent does. The last wait shows that
 * the issue is not closed before the run has ended.
 */
export const trivial = (change: string) => `set -e
step() { "$WOZKA_BIN/wozka" host-step "$@"; }
step status --to started
mkdir -p .wozka/out
${change}
echo 'Add the file' > .wozka/out/commit.md
step commit --text .wozka/out/commit.md
step update
step push
echo 'Add the file' > .wozka/out/pull-request.md
step pull-request --text .wozka/out/pull-request.md
step status --to review
sleep 1
`;
/** The one file with the one line, by the title of the issue. */
export const WORD = `f=$(sed -n 's/.*Add the file \\(real-run[^" ]*txt\\).*/\\1/p' .wozka/in/ticket.json | head -1); w=$(basename "$f" .txt); mkdir -p real-run`;
export const GOOD = `${WORD}; echo "The word of this run is $w." > "$f"`;
export const TRIVIAL = `printf 'It is small.' > ../answer/why.md; echo '{"workflow":"trivial","why":"why.md"}' > ../answer/answer.json`;
export const QUESTION = `printf 'Which file?' > ../answer/questions.md; echo '{"questions":"questions.md"}' > ../answer/answer.json`;

/** Runs a ticket with the stand-ins. `hinder` can change GitHub once the factory is there. */
export async function tried({ steps = {}, more = {}, hinder }: { steps?: Record<string, string>; more?: Partial<Trying>; hinder?: (at: Machine, layout: Layout) => void } = {}) {
  const at = await machine();
  const ready = await readyFor(at.env, at.elsewhere);
  const said: string[] = [];
  const homes: string[] = [];
  const pids = join(tempDir(), 'pids');
  const install = async (_: Ready, layout: Layout) => {
    homes.push(layout.home);
    const release = join(layout.releases, '1.0.0');
    mkdirSync(release, { recursive: true, mode: 0o700 });
    fillStandIn(release, '0.20.0-wozka.1', 'a'.repeat(40));
    symlinkSync('releases/1.0.0', layout.current);
    // An installed program knows its factory by where it is, also when a step starts it. This one is told.
    const place = JSON.stringify({ url: at.gitHub.url, lfsUrl: at.gitHub.lfsUrl, address: at.gitHub.address });
    writeProgram(join(release, 'wozka'), `#!/bin/sh\necho $$ >> '${pids}'\nWOZKA_HOME='${layout.home}' WOZKA_TEST_REAL='${place}' exec '${process.execPath}' --no-env-file '${join(import.meta.dir, 'real-main.ts')}' "$@"\n`);
    await prepareHome(layout);
    mkdirSync(join(layout.archonHome, 'steps'));
    for (const [name, script] of Object.entries({ triage: TRIVIAL, trivial: trivial(GOOD), ...steps })) writeFileSync(join(layout.archonHome, 'steps', name), script);
    hinder?.(at, layout);
    return join(layout.bin, 'wozka');
  };
  const error = await tryTicket(ready, { install, say: line => said.push(line), askMs: 100, limitMs: 60_000, endMs: 30_000, stopMs: 30_000, ...more }).then(() => undefined, (error: Error) => error);
  // For the person who runs it. Here the test is done with them.
  const logs = logsOf(error);
  if (logs !== '') stops.push(async () => rmSync(logs, { recursive: true }));
  return { at, said, error, home: homes[0]!, pids: readFileSync(pids, 'utf8').trim().split('\n').map(Number) };
}
export type Tried = Awaited<ReturnType<typeof tried>>;

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
/** Does something once, when the run looks what the end of the ticket left. */
export const afterTheEnd = (act: (at: Machine, layout: Layout, number: number) => unknown) => (at: Machine, layout: Layout): void => {
  const before = at.gitHub.intercept!;
  let done = false;
  at.gitHub.intercept = async (request, text) => {
    const issue = at.gitHub.issues[0];
    if (!done && issue?.state === 'closed' && request.url.includes('/git/matching-refs/')) {
      done = true;
      await act(at, layout, issue.number);
    }
    return before(request, text);
  };
};
/** GitHub fails the first `times` calls like this one, after it did what `did` says, or with the answer that this gives. */
export const failing = (at: Machine, call: RegExp, times: number, did?: (text: string) => unknown): void => {
  const before = at.gitHub.intercept!;
  let left = times;
  at.gitHub.intercept = (request, text) => {
    if (left === 0 || !call.test(`${request.method} ${request.url}`)) return before(request, text);
    left--;
    const answer = did?.(text);
    return answer instanceof Response ? answer : Response.json({ message: 'Server Error' }, { status: 502 });
  };
};

/** Nothing of the run is left: on GitHub, in sbx and on this machine. */
export async function isClean({ at, home, pids }: Tried): Promise<void> {
  expect((await at.gitHub.git.text(['for-each-ref', '--format=%(refname)', 'refs/heads'])).trim()).toBe('refs/heads/main');
  expect(at.gitHub.issues.map(({ state }) => state)).toEqual(['closed']);
  expect(at.gitHub.pulls.filter(({ state }) => state === 'open')).toEqual([]);
  expect([...at.labels]).toEqual([]);
  expect(await at.sbx.sandboxes()).toEqual([]);
  expect(existsSync(dirname(home))).toBe(false);
  expect(pids.length).toBeGreaterThan(2);
  expect(pids.filter(isAlive)).toEqual([]);
  // Archon, whose program is in the factory's folder.
  expect(Bun.spawnSync(['/bin/ps', '-axww', '-o', 'command='], { env: {}, stdout: 'pipe' }).stdout.toString()).not.toContain(home);
}
/** The folder with the logs that the error names. */
export const logsOf = (error: Error | undefined): string => /The logs are in (\S+)\. Remove/.exec(error?.message ?? '')?.[1] ?? '';
