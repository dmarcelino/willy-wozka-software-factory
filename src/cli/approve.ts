import { createInterface } from 'node:readline';
import { findGitLfs } from '../git.ts';
import { readContent } from '../guard/content.ts';
import type { GuardOptions } from '../guard/guard.ts';
import { approveRequests, describeRequest, requestsFor, riskOf } from '../guard/request.ts';
import { SbxDriver } from '../sandbox/sbx-driver.ts';
import { inTheWay, nameOf, ticketNamed } from '../sandbox/shell.ts';
import { type SandboxOptions, whileIdle } from '../sandbox/ticket-sandbox.ts';
import { findSbx } from '../sbx.ts';
import { openStore } from '../state/store.ts';
import { findWorktree } from '../state/worktrees.ts';
import { Clone, type CloneOptions, fetchBase } from '../worktree/clone.ts';
import { checkedRepo } from '../worktree/names.ts';
import { factoryIn } from './approvals.ts';
import { type Command, command, UsageError } from './command.ts';

const NAME = 'approve';

/** Only tests take a repo from elsewhere than GitHub. */
export const approveCommand = ({ remote }: Pick<CloneOptions, 'remote'> = {}): Command => command({
  name: NAME,
  summary: 'See what a repo may do on this machine, and approve it',
  details:
    "Shows the repo's .archon/ folder and its .wozka/sandbox.yaml, or what changed in them since your last approval, and asks whether you approve exactly that. Until you do, the factory starts nothing for that repo.\n" +
    'Files in .archon/ can start programs on this machine, outside the sandbox. This command needs a terminal, and no option skips the question.',
  arguments: [{ name: 'what', help: 'A repo, such as github.com/acme/webshop. Or a ticket, such as 12 or github.com/acme/webshop/12, to include what is in its worktree' }],
  options: { base: { type: 'string', value: 'branch', help: "The branch of the repo to look at. By default the repo's default branch. A ticket has its own" } },
  async run({ values, args: [what], context: { env, out } }) {
    const isRepo = /^github\.com\/[^/]*\/[^/]*$/i.test(what!);
    if (!isRepo && values.base !== undefined) throw new UsageError('--base is for a repo. A ticket has its own base branch', NAME);
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Approving needs a terminal, and this was started without one. Nothing was approved');
    const layout = factoryIn(env);
    const store = openStore(layout);
    try {
      const options: SandboxOptions = { layout, store, driver: new SbxDriver({ program: findSbx(env.PATH) }), remote, gitLfs: findGitLfs(env.PATH) };
      const ticket = isRepo ? undefined : ticketNamed(store, what!);
      const known = ticket && findWorktree(store, ticket);
      if (ticket !== undefined && known === undefined) throw new Error(`Ticket ${nameOf(ticket)} has no worktree yet. Approve its repo, such as: wozka approve github.com/acme/webshop`);
      const repo = known?.repo ?? checkedRepo(what!);
      const { base, commit } = await fetchBase(layout, repo, options, known?.base ?? values.base);
      // Read once. Everything after this works with what was read.
      const read = ticket && (await whileIdle(options, ticket, async ({ folder }) => readContent(folder)));
      if (typeof read === 'string') throw new Error(`${inTheWay(nameOf(ticket!), read)}. Nothing was approved`);

      const guard: GuardOptions = { layout, store, clone: Clone.reader(layout, repo, options) };
      const { requests, refused } = await requestsFor(guard, { commit, base, worktree: read && { ticket: nameOf(ticket!), found: read.result } });
      const never = refused.length === 0 ? '' : `This cannot be approved, and no run starts while it is there:\n${refused.map(line => `  ${line}`).join('\n')}`;
      if (requests.length === 0) {
        if (never !== '') throw new Error(never);
        out(`There is nothing to approve for ${ticket === undefined ? repo : `ticket ${nameOf(ticket)}`}.`);
        return 0;
      }
      for (const request of requests) out(`${describeRequest(request, process.stdout.columns || 80).join('\n')}\n`);
      if (never !== '') out(`${never}\n`);
      out(riskOf(repo, requests));
      if ((await answerTo('\nDo you approve this? Type yes, or anything else to leave it: ')) !== 'yes') throw new Error('Nothing was approved');
      await approveRequests(guard, requests);
      out('Approved.');
      return 0;
    } finally {
      store.close();
    }
  },
});

export const approve = approveCommand();

/** What the developer types. Undefined when they end the command or the terminal is gone. */
async function answerTo(question: string): Promise<string | undefined> {
  if (!(await silence())) return undefined;
  return await new Promise(resolve => {
    const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    lines.once('SIGINT', () => lines.close());
    lines.once('close', () => resolve(undefined));
    lines.question(question, answer => {
      resolve(answer.trim());
      lines.close();
    });
  });
}

/**
 * Throws away what was typed before the question, because that was no answer to it. Waits until nothing has come for a
 * moment. Returns false when the developer ends the command or the terminal is gone.
 */
function silence(): Promise<boolean> {
  const { stdin } = process;
  return new Promise(resolve => {
    const done = (goOn: boolean) => {
      clearTimeout(timer);
      stdin.off('data', onData).off('end', onEnd).off('error', onEnd);
      stdin.setRawMode(false);
      resolve(goOn);
    };
    const onEnd = () => done(false);
    // Ctrl-C and Ctrl-D are no signals while single keys are read.
    const onData = (data: Buffer) => (/[\u0003\u0004]/.test(data.toString()) ? done(false) : timer.refresh());
    const timer = setTimeout(() => done(true), 200);
    // As single keys, because the terminal otherwise keeps back a line that has not ended.
    stdin.setRawMode(true);
    stdin.on('data', onData).on('end', onEnd).on('error', onEnd);
  });
}
