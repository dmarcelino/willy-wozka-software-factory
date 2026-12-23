// Runs one call for the sandbox of a ticket from source, and kills itself at the given step, as a crash would.
// The sandbox suite compiles it, as a release is.
// Usage: ticket-driver.ts <open|update|commit|end|triage|endTriage|sweep|use|script|run|spec> <step or -> <JSON with home, url or urls by repo, sbx, ticket, wanted>
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { layoutOf } from '../src/layout.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { duringRun, endTicket, endTriage, findPlace, openTicket, openTriage, type SandboxOptions, sweep, updateTicket, useSandbox } from '../src/sandbox/ticket-sandbox.ts';
import { approve } from '../src/state/approvals.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { commitWorktree } from '../src/worktree/commit.ts';
import { runCli } from '../src/cli.ts';
import { specCommand } from '../src/cli/spec.ts';
import { AUTHOR } from './git-repos.ts';

const [call, killAt, json] = process.argv.slice(2) as [string, string, string];
const { home, url, urls, sbx, ticket, wanted, mise, folder, mark, holdMs = 0, script, realNames = false, secrets, approved = [], args = [] } = JSON.parse(json);
const layout = layoutOf(home);
const store = openStore(layout);
recordTicket(store, ticket);
for (const { repo, kind = 'sandbox', sha256 } of approved) approve(store, repo, kind, sha256);
const options: SandboxOptions = {
  layout,
  store,
  driver: new SbxDriver({ program: sbx, ...(!realNames && { resolve: async () => ['203.0.113.1'] }) }),
  remote: repo => ({ url: urls?.[repo] ?? url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' }),
  mise,
  keychain: async name => secrets[name],
  onStep: step => {
    if (step === killAt) process.kill(process.pid, 'SIGKILL');
  },
};
if (call === 'open') await openTicket(options, ticket, wanted);
else if (call === 'update') console.log(JSON.stringify(await updateTicket(options, ticket, AUTHOR)));
else if (call === 'commit') {
  // As the step `commit` does, with the sandbox stopped.
  console.log(JSON.stringify(await commitWorktree({ ...options, onStep: undefined }, ticket, { author: AUTHOR, message: Outgoing.message('Work of an agent'), secrets: [] })));
}
else if (call === 'end') await endTicket(options, ticket);
else if (call === 'triage') {
  // Writes the input given, as the factory writes its own, and prints where the three folders are.
  const { input = {} } = JSON.parse(json) as { input?: Record<string, string> };
  const triage = await openTriage(options, ticket, wanted, ({ input: folder }) => {
    for (const [name, text] of Object.entries(input)) writeFileSync(`${folder}/${name}`, text);
  });
  console.log(JSON.stringify(triage));
}
else if (call === 'script') {
  // What a step would do: the script runs in the sandbox with the variables of a step.
  const result = await useSandbox(options, findPlace(options, realpathSync(folder))!, ({ name, env, folder }) =>
    options.driver.exec(name, ['bash', '-c', script], { env, folder, timeoutMs: 10 * 60_000 })
  );
  console.log(JSON.stringify(result));
}
else if (call === 'run') {
  // Holds a run as Archon would, without a step.
  await duringRun(options, ticket, wanted, async () => {
    writeFileSync(mark, '');
    while (existsSync(mark)) await Bun.sleep(50);
  });
}
else if (call === 'spec') {
  // `wozka spec` with the args given, from the repo of the test in the place of GitHub, with the real sbx. Exits with its code.
  const command = specCommand({ remote: options.remote, driver: options.driver, keychain: options.keychain });
  const context = { manifest: undefined, env: { PATH: process.env.PATH ?? '', WOZKA_HOME: home }, out: (line: string) => console.log(line), err: (line: string) => console.error(line) };
  process.exitCode = await runCli(['spec', ...args], context, [command]);
}
else if (call === 'endTriage') await endTriage(options, ticket);
else if (call === 'sweep') console.log(JSON.stringify(await sweep(options)));
else {
  // Says when it has the sandbox and when it gives it back.
  await useSandbox(options, findPlace(options, realpathSync(folder))!, async () => {
    console.log(`start ${Date.now()}`);
    if (mark !== undefined) writeFileSync(mark, '');
    if (killAt === 'use') process.kill(process.pid, 'SIGKILL');
    const until = Date.now() + holdMs;
    while (Date.now() < until && (mark === undefined || existsSync(mark))) await Bun.sleep(50);
    console.log(`end ${Date.now()}`);
  });
}
