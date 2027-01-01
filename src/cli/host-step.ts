import { realpathSync } from 'node:fs';
import { MOMENTS, type Moment } from '../config/machine.ts';
import { checkOpenSpec, closeSpec, commitWork, type HostStepOptions, moveStatus, openMissing, openPullRequest, postComment, postReplies, postVerdict, pushWork, updateWork } from '../host-steps/host-steps.ts';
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
  commit: { text: false, options: ['text', 'message', 'spec'] },
  update: { text: false, options: ['if-asked'] },
  push: { text: false, options: ['spec'] },
  'pull-request': { text: true, options: ['text', 'draft', 'spec', 'then', 'missing'] },
  comment: { text: true, options: ['text', 'pull-request'] },
  reply: { text: true, options: ['text', 'spec'] },
  status: { text: false, options: ['to'] },
  verdict: { text: true, options: ['text'] },
  'openspec-check': { text: false, options: [] },
  'close-spec': { text: false, options: [] },
};

/** Only tests take a repo from elsewhere than GitHub. */
export const hostStepCommand = (elsewhere: Pick<HostStepOptions, 'remote' | 'tokens' | 'appKeys' | 'address'> = {}): Command => command({
  name: NAME,
  summary: 'Commit, update with the base branch, push, open the pull request or the spec pull request, comment, reply to review comments, move the status, post the verdict on a pull request, check whether OpenSpec is set up or close the spec pull request, for the ticket whose folder this is started in',
  details: `The steps are ${Object.keys(STEPS).join(', ')}. Each prints its result as JSON, except openspec-check, which prints set-up or missing, and fails with exit code 1 when it was refused. Workflows call it: docs/sandboxes.md.`,
  internal: true,
  arguments: [{ name: 'step', help: Object.keys(STEPS).join(', ') }],
  options: {
    text: { type: 'string', value: 'file', help: `The text that an agent wrote, directly in ${OUT}/. The first line is the subject of the commit, or the title of the pull request. For reply, the replies as JSON; for verdict, the verdict as JSON` },
    message: { type: 'string', value: 'text', help: 'For commit: the message, given by the workflow, in the place of a text of an agent' },
    spec: { type: 'boolean', help: "For push, pull-request and reply: the ticket's spec branch and its spec pull request, in the place of its branch and pull request. For commit: refuse it when anything outside openspec/ changed" },
    then: { type: 'string', value: 'workflow', help: 'For pull-request --spec: the workflow that a valid approval of the spec starts' },
    draft: { type: 'boolean', help: 'Open the pull request as a draft' },
    missing: { type: 'boolean', help: 'For pull-request in a fix run: only in the repos of the ticket that have a pushed change and no open pull request. The text may be missing' },
    'pull-request': { type: 'boolean', help: 'Comment on the pull request and not on the issue' },
    'if-asked': { type: 'boolean', help: `For update of a pull request handed to the factory: merge the base branch also when the agent asked for it in ${OUT}/update.json` },
    to: { type: 'string', value: 'moment', help: `For status: ${MOMENTS.join(' or ')}. The names of the statuses come from the machine configuration` },
  },
  async run({ values, args: [step], context: { env, out } }) {
    const known = Object.hasOwn(STEPS, step!) ? STEPS[step!]! : undefined;
    if (known === undefined) throw new UsageError(`There is no step '${step}'`, NAME);
    const other = Object.keys(values).find(name => !known.options.includes(name));
    if (other !== undefined) throw new UsageError(`The step ${step} has no option --${other}`, NAME);
    if (known.text && values.text === undefined) throw new UsageError(`The step ${step} needs --text`, NAME);
    if (step === 'commit' && (values.text === undefined) === (values.message === undefined)) throw new UsageError('The step commit needs either --text or --message', NAME);
    if (step === 'pull-request' && (values.spec === true) !== (values.then !== undefined)) throw new UsageError('The step pull-request takes --spec and --then together', NAME);
    if (step === 'pull-request' && values.spec === true && values.draft === true) throw new UsageError('A spec pull request is always a draft: leave out --draft', NAME);
    if (step === 'pull-request' && values.missing === true && (values.spec === true || values.draft === true)) throw new UsageError('The step pull-request takes --missing without --spec and --draft', NAME);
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
      // A word a workflow's condition can test.
      out(step === 'openspec-check' ? (result as { result: string }).result : JSON.stringify(result));
      if (!('result' in result) || result.result !== 'moved') return 0;
      const repos = 'repos' in result ? (result.repos ?? []) : [];
      if (repos.some(({ result }) => result === 'pushed')) throw new Error(`Somebody pushed to the ticket's branch while the factory did, so not every repo got its commits. Not pushed: ${repos.filter(({ result }) => result === 'moved').map(({ repo }) => repo).join(', ')}.`);
      if ('fix' in result && result.fix !== undefined) throw new Error(`The branch ${result.fix.branch} on GitHub has commits that are not in the ticket's worktree, so the fix cannot go there, and it may not go to the pull request's own branch. Nothing was pushed. Merge the pull request from it or delete the branch, and comment again.`);
      throw new Error(`The ticket's branch on GitHub has commits that are not in its worktree${repos.length === 0 ? '' : `, in ${repos.filter(({ result }) => result === 'moved').map(({ repo }) => repo).join(', ')}`}. Nothing was pushed.`);
    } finally {
      for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(name, stop);
      store.close();
    }
  },
});

export const hostStep = hostStepCommand();

async function run(step: string, options: HostStepOptions, ticket: Ref, values: { text?: string; message?: string; draft?: boolean; missing?: boolean; spec?: boolean; then?: string; 'pull-request'?: boolean; 'if-asked'?: boolean; to?: string }, author: { name: string; email: string }) {
  const text = values.text ?? '';
  if (step === 'commit') return await commitWork(options, ticket, { author, text: values.text, message: values.message, spec: values.spec });
  if (step === 'openspec-check') return await checkOpenSpec(options, ticket);
  if (step === 'push') return await pushWork(options, ticket, { spec: values.spec });
  if (step === 'close-spec') return await closeSpec(options, ticket);
  if (step === 'update') return await updateWork(options, ticket, { author, ifAsked: values['if-asked'] });
  if (step === 'verdict') return await postVerdict(options, ticket, { text });
  if (step === 'pull-request' && values.missing) return await openMissing(options, ticket, { text });
  if (step === 'pull-request') return await openPullRequest(options, ticket, { text, draft: values.draft, spec: values.spec, then: values.then });
  if (step === 'status') return await moveStatus(options, ticket, values.to as Moment);
  if (step === 'reply') return await postReplies(options, ticket, { text, spec: values.spec });
  return await postComment(options, ticket, { text, on: values['pull-request'] ? 'pull request' : 'issue' });
}
