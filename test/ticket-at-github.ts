// A ticket with its worktree and sandbox, and the stand-in for GitHub with its repo. For tests of the steps that write there.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Git } from '../src/git.ts';
import type { HostStepOptions } from '../src/host-steps/host-steps.ts';
import { openTicket, type TicketWish } from '../src/sandbox/ticket-sandbox.ts';
import type { Ref } from '../src/state/tickets.ts';
import { appKeysOf, standInGitHub, TOKEN } from './stand-in-github.ts';
import { REPO, TICKET, ticketFactory, writeFiles } from './ticket-factory.ts';

/** `branches` are made on GitHub from the first commit too, before the worktree is opened, as for a pull request's branch. */
export async function ticketAtGitHub({ files = { 'README.md': 'example\n', 'src/cart.ts': 'one\n' }, secrets = {}, wanted = {}, branches = [] }: { files?: Record<string, string>; secrets?: Record<string, string>; wanted?: Partial<TicketWish>; branches?: string[] } = {}) {
  const at = await ticketFactory({ files });
  const gitHub = await standInGitHub();
  const publish = (branch = 'main') => new Git(join(at.upstream.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', '--force', gitHub.dir, `HEAD:refs/heads/${branch}`]);
  await publish();
  for (const branch of branches) await publish(branch);
  const values = { ...secrets };
  const options: HostStepOptions = {
    ...at.options, tokens: async () => TOKEN, appKeys: appKeysOf(gitHub), address: gitHub.address,
    remote: () => ({ url: gitHub.url, lfsUrl: gitHub.lfsUrl, protocol: 'http' }),
    keychain: async name => {
      if (values[name] === undefined) throw new Error(`The keychain has no secret ${name}`);
      return values[name];
    },
  };
  const open = (ticket: Ref = TICKET) => openTicket(options, ticket, { repo: REPO, title: 'Cart', secrets: Object.keys(secrets).map(name => ({ name, keychain: name })), ...wanted });
  const { branch } = await open();
  return {
    at, gitHub, options, branch, publish, open, values,
    folder: at.folder(),
    write: (files: Record<string, string>) => writeFiles(at.folder(), files),
    /** What an agent leaves for a step. */
    text: (name: string, text: string | Uint8Array) => {
      writeFiles(at.folder(), { [`.wozka/out/${name}`]: '' });
      writeFileSync(join(at.folder(), '.wozka/out', name), text);
      return `.wozka/out/${name}`;
    },
    /** Like the variable WOZKA_TEST_GITHUB_AT of `host-step-main.ts`. */
    place: JSON.stringify({ url: gitHub.url, lfsUrl: gitHub.lfsUrl, address: gitHub.address }),
    log: async () => (await at.git().text(['log', '--format=%s'])).trim().split('\n'),
  };
}
export type TicketAtGitHub = Awaited<ReturnType<typeof ticketAtGitHub>>;
