import { realpathSync } from 'node:fs';
import { MOMENTS, type Moment } from '../config/machine.ts';
import { commitWork, type HostStepOptions, moveStatus, openPullRequest, postComment, postReplies, pushWork, updateWork } from '../host-steps/host-steps.ts';
import { OUT } from '../outgoing/agent-file.ts';
import { SbxDriver } from '../sandbox/sbx-driver.ts';
import { findPlace } from '../sandbox/ticket-sandbox.ts';
import { openStore } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { factoryIn } from './approvals.ts';
import { type Command, command, UsageError } from './command.ts';

const NAME = 'host-step';

/** The options that each step knows, and whether it needs a text. */
const STEPS: Record<string, { text: boolean; options: readonly string[] }> = {
  commit: { text: true, options: ['text'] },
  update: { text: false, options: [] },
  push: { text: false, options: [] },
  'pull-request': { text: true, options: ['text', 'draft'] },
  comment: { text: true, options: ['text', 'pull-request'] },
  reply: { text: true, options: ['text'] },
  status: { text: false, options: ['to'] },
};

/** Only tests take a repo from elsewhere than GitHub. */
export const hostStepCommand = (elsewhere: Pick<HostStepOptions, 'remote' | 'tokens' | 'address'> = {}): Command => command({
  name: NAME,
  summary: 'Commit, update with the base branch, push, open the pull request, comment, reply to review comments or move the status, for the ticket whose folder this is started in',
  details: `The steps are ${Object.keys(STEPS).join(', ')}. Each prints its result as JSON, and fails with exit code 1 when it was refused. Workflows call it: docs/sandboxes.md.`,
  internal: true,
  arguments: [{ name: 'step', help: Object.keys(STEPS).join(', ') }],
  options: {
    text: { type: 'string', value: 'file', help: `The text that an agent wrote, directly in ${OUT}/. The first line is the subject of the commit, or the title of the pull request. For reply, the replies as JSON` },
    draft: { type: 'boolean', help: 'Open the pull request as a draft' },
    'pull-request': { type: 'boolean', help: 'Comment on the pull request and not on the issue' },
    to: { type: 'string', value: 'moment', help: `For status: ${MOMENTS.join(' or ')}. The names of the statuses come from the machine configuration` },
  },
  async run({ values, args: [step], context: { env, out } }) {
    const known = Object.hasOwn(STEPS, step!) ? STEPS[step!]! : undefined;
    if (known === undefined) throw new UsageError(`There is no step '${step}'`, NAME);
    const other = Object.keys(values).find(name => !known.options.includes(name));
    if (other !== undefined) throw new UsageError(`The step ${step} has no option --${other}`, NAME);
    if (known.text && values.text === undefined) throw new UsageError(`The step ${step} needs --text`, NAME);
    // A fixed word: nothing else names where a ticket goes.
    if (step === 'status' && !(MOMENTS as readonly string[]).includes(values.to ?? '')) throw new UsageError(`The step status needs --to ${MOMENTS.join(' or ')}`, NAME);

    const layout = factoryIn(env);
    const store = openStore(layout);
    const stopping = new AbortController();
    const stop = () => stopping.abort();
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, stop);
    try {
      const folder = realpathSync(process.cwd());
      const place = findPlace({ layout, store }, folder);
      if (place?.work === undefined) throw new Error(`${folder} is not the worktree of an open ticket. Nothing was done.`);
      const options: HostStepOptions = {
        ...elsewhere, layout, store, signal: stopping.signal, driver: new SbxDriver({ program: env.WOZKA_SBX || undefined }), gitLfs: env.WOZKA_GIT_LFS || undefined,
      };
      const author = { name: env.WOZKA_AUTHOR_NAME ?? '', email: env.WOZKA_AUTHOR_EMAIL ?? '' };
      // The engine passes the author of the machine configuration: docs/engine.md.
      if ((step === 'commit' || step === 'update') && (author.name === '' || author.email === '')) {
        throw new Error(`The factory has no author for its commits. Name one with \`author\` (a name and an email address) in ~/.wozka/config.yaml: docs/configuration.md. Nothing was ${step === 'commit' ? 'committed' : 'merged'}.`);
      }
      const result = await run(step!, options, place.ticket, values, author);
      out(JSON.stringify(result));
      if (!('result' in result) || result.result !== 'moved') return 0;
      throw new Error("The ticket's branch on GitHub has commits that are not in its worktree. Nothing was pushed.");
    } finally {
      for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(name, stop);
      store.close();
    }
  },
});

export const hostStep = hostStepCommand();

async function run(step: string, options: HostStepOptions, ticket: Ref, values: { text?: string; draft?: boolean; 'pull-request'?: boolean; to?: string }, author: { name: string; email: string }) {
  const text = values.text ?? '';
  if (step === 'commit') return await commitWork(options, ticket, { author, text });
  if (step === 'push') return await pushWork(options, ticket);
  if (step === 'update') return await updateWork(options, ticket, { author });
  if (step === 'pull-request') return await openPullRequest(options, ticket, { text, draft: values.draft });
  if (step === 'status') return await moveStatus(options, ticket, values.to as Moment);
  if (step === 'reply') return await postReplies(options, ticket, { text });
  return await postComment(options, ticket, { text, on: values['pull-request'] ? 'pull request' : 'issue' });
}
