import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { applyPlan, planChange } from '../control/config-change.ts';
import { askedFor, confirmCommand, EXPIRES_MS, isExpired, listRequests, type PendingRequest, readRequest, rejectCommand, removeRequest, describeRequest } from '../control/requests.ts';
import { TERMINAL } from '../control/source.ts';
import { countsLine, watchRuns } from '../control/watching.ts';
import type { Layout } from '../layout.ts';
import { nameOf, ticketNamed } from '../sandbox/shell.ts';
import { openSpecNamed } from '../spec/open.ts';
import { countsOf, pauseOf, resume as endPause } from '../state/breaker.ts';
import { openStore, type Store } from '../state/store.ts';
import { visibleName } from '../visible.ts';
import { factoryIn } from './approvals.ts';
import { waitingLine } from './resume.ts';
import { approveFiles } from './approve.ts';
import { atTerminal, saysYes } from './ask.ts';
import { type CliContext, type Command, type Description, UsageError } from './command.ts';
import { showPlan } from './config.ts';
import { drop, removedByDrop, type SpecElsewhere } from './spec.ts';

// `wozka requests`: what a session asked for and only the developer decides, docs/mcp.md. A confirmed request does what
// its own command does, worked out from what is there now. The request only says which command.

const NAME = 'requests';
const ACTIONS = ['confirm', 'reject'];

const DESCRIPTION: Description = {
  name: NAME,
  summary: 'See what an AI tool asked for through the MCP server, and confirm or reject it',
  details:
    'Without an action, it lists the requests that wait for you: a change of the configuration, the approval of what a repo may do on this machine, the end of a pause, or the end of a spec. Actions:\n' +
    '  confirm <id>   Show exactly what will change, ask, and do it\n' +
    '  reject <id>    Remove the request, and change nothing else\n\n' +
    'Confirming needs a terminal, and no option skips the question. A request ends after 7 days. More: docs/mcp.md.',
  arguments: [
    { name: 'action', help: 'confirm or reject', optional: true },
    { name: 'id', help: 'The id of the request, from the list', optional: true },
  ],
  options: { json: { type: 'boolean', help: 'For the list: answer in JSON' } },
};

/** Only tests give stand-ins. */
export const requestsCommand = (elsewhere: SpecElsewhere = {}): Command => ({
  ...DESCRIPTION,
  async run(argv, context) {
    let parsed;
    try {
      parsed = parseArgs({ args: [...argv], options: { json: { type: 'boolean' } }, strict: true, allowPositionals: true });
    } catch (error) {
      throw new UsageError((error as Error).message, NAME);
    }
    const [action, id, extra] = parsed.positionals;
    if (action !== undefined && !ACTIONS.includes(action)) throw new UsageError(`There is no action '${visibleName(action)}'. The actions are confirm and reject`, NAME);
    if (action !== undefined && id === undefined) throw new UsageError(`Missing argument <id> of ${action}`, NAME);
    if (extra !== undefined) throw new UsageError(`Unexpected argument '${visibleName(extra)}'`, NAME);
    if (action !== undefined && parsed.values.json === true) throw new UsageError('--json is for the list', NAME);
    const layout = factoryIn(context.env);
    if (action === undefined) return list(layout, context, parsed.values.json === true);
    if (action === 'confirm') return await confirm(layout, context, elsewhere, id!);
    if (!removeRequest(layout, id!)) throw new Error(`There is no request ${visibleName(id!)}`);
    context.out(`The request ${id} was removed. Nothing else changed.`);
    return 0;
  },
});

export const requests = requestsCommand();

function list(layout: Layout, { out }: CliContext, json: boolean): number {
  const found = listRequests(layout);
  const columns = process.stdout.columns || 80;
  if (json) out(JSON.stringify(found.map(({ id, ...request }) => ({ id, ...request, ...(request.problem === undefined && { confirm: confirmCommand(id) }), reject: rejectCommand(id) })), null, 2));
  else if (found.length === 0) out('Nothing waits for you.');
  for (const { id, asks, createdAt, source, problem } of json ? [] : found) {
    const lines = problem === undefined ? [`${id}, ${ageOf(createdAt!)}`, ...askedFor(asks, source, columns), `  Confirm: ${confirmCommand(id)}`] : [`${id}  This request cannot be read. ${problem}`];
    out([...lines, `  Reject:  ${rejectCommand(id)}`].join('\n'));
  }
  return 0;
}

function ageOf(at: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
  const [number, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return number === 0 ? 'just now' : `${number} ${unit}${number === 1 ? '' : 's'} ago`;
}

async function confirm(layout: Layout, context: CliContext, elsewhere: SpecElsewhere, id: string): Promise<number> {
  if (!atTerminal()) throw new Error('Confirming needs a terminal, and this was started without one. Nothing was changed');
  const read = readRequest(layout, id);
  if (read === undefined) throw new Error(`There is no request ${visibleName(id)}. See those that wait with: wozka requests`);
  const reject = `To remove the request: ${rejectCommand(id)}`;
  if (read.problem !== undefined) throw new Error(`The request ${id} cannot be read, so it cannot be confirmed. ${read.problem}. ${reject}`);
  const { request, bytes } = read;
  if (isExpired(request)) throw new Error(`The request ${id} has expired: it is older than ${EXPIRES_MS / 86_400_000} days. Nothing was changed. ${reject}`);
  const columns = process.stdout.columns || 80;
  context.out(`Request ${id}, ${ageOf(request.createdAt)}. Nobody checked who asked:\n${askedFor(describeRequest(request), request.source, columns).join('\n')}\n`);
  const doing: Doing = {
    layout, context, elsewhere,
    ask: async question => {
      if (!(await saysYes(question))) throw new Left();
    },
    stillThere: () => {
      const now = readRequest(layout, id);
      if (now?.request === undefined || !now.bytes.equals(bytes) || isExpired(now.request)) throw new Error('The request was changed in the meantime, so nothing was done. Look at it again with: wozka requests');
    },
  };
  try {
    await KINDS[request.kind](doing, request as never);
  } catch (error) {
    if (error instanceof Left) throw new Error(`Nothing was changed. The request ${id} still waits. ${reject}`);
    throw new Error(`${(error as Error).message}\nThe request ${id} still waits. Confirm it again with: ${confirmCommand(id)}\n${reject}`);
  }
  removeRequest(layout, id);
  return 0;
}

/** Another answer than `yes`. */
class Left extends Error {}

interface Doing {
  layout: Layout;
  context: CliContext;
  elsewhere: SpecElsewhere;
  /** Throws on every answer but `yes`. */
  ask: (question: string) => Promise<void>;
  /** Throws when the request is not the one that was read first. */
  stillThere: () => void;
}
type Of<K extends PendingRequest['kind']> = Extract<PendingRequest, { kind: K }>;

const KINDS: { [K in PendingRequest['kind']]: (doing: Doing, request: Of<K>) => Promise<void> } = {
  async config({ layout, context, elsewhere, ask, stillThere }, { id, args, source }) {
    const plan = planChange(layout.config, args);
    if (plan === undefined) return context.out('The configuration is like that already. The request no longer waits.');
    await showPlan(plan, { ...elsewhere, layout }, context);
    await ask('Do you want this change?');
    stillThere();
    // Refuses when the file is not the one the difference was made from.
    await applyPlan(plan, { layout, source, request: id });
    context.out(`Changed. ${countsLine(plan.setting.counts, watchRuns(layout))}`);
  },

  async approve({ context, elsewhere, stillThere }, { args }) {
    // It asks by itself, and approves only the content that it showed.
    await approveFiles(args, context, { remote: elsewhere.remote, onYes: stillThere, onNo: () => new Left() });
  },

  async resume({ layout, context, ask, stillThere }, { args }) {
    await withStore(layout, async store => {
      const ticket = ticketNamed(store, args.ticket);
      const pause = pauseOf(store, ticket);
      if (pause === undefined) throw new Error(`The factory has not paused ticket ${nameOf(ticket)}. Nothing was changed.`);
      const { run, comment } = countsOf(store, ticket);
      const line = (what: string, { hour, day }: { hour: number; day: number }) => `  ${what}: ${hour} in the last hour, ${day} in the last day`;
      context.out(
        `Ticket ${nameOf(ticket)} is paused since ${pause.pausedAt.slice(0, 16).replace('T', ' ')} UTC: the factory ${pause.reason === 'runs' ? 'started more runs' : 'posted more comments'} on it than the limits allow.\n` +
          `${line('Runs', run)}\n${line('Comments', comment)}\nAfter the pause these no longer count, and the factory handles what happened on the ticket since.`
      );
      await ask('Do you want to end this pause?');
      stillThere();
      if (pauseOf(store, ticket)?.pausedAt !== pause.pausedAt) throw new Error('The pause is not the one that was shown. Nothing was changed.');
      const { waiting } = endPause(store, ticket);
      context.out(`The pause of ticket ${nameOf(ticket)} has ended. ${waitingLine(waiting)}`);
    });
  },

  async drop({ layout, context, elsewhere, ask, stillThere }, { args }) {
    await withStore(layout, async store => {
      const run = { context, elsewhere, json: false, source: TERMINAL };
      const ticket = openSpecNamed(store, args.spec);
      const removed = await removedByDrop(run, layout, store, ticket);
      context.out(
        removed === undefined
          ? `This ends the spec ${args.spec}. It has no worktree.`
          : `This ends the spec ${args.spec} and removes its worktree, its sandbox and the local branch ${removed.branch}${removed.pushed ? ', and the same branch on GitHub' : ''}, for good:\n  ${removed.folder}\n` +
              (removed.changed === undefined ? 'What changed in it cannot be listed: the folder is gone, or it is not as the factory made it.' : removed.changed.length === 0 ? 'Nothing in it is without a commit.' : `${removed.changed.length} file${removed.changed.length === 1 ? '' : 's'} in it changed and ${removed.changed.length === 1 ? 'was' : 'were'} never committed.`)
      );
      await ask('Do you want to drop this spec?');
      stillThere();
      if (!Bun.deepEquals(await removedByDrop(run, layout, store, ticket), removed)) throw new Error('The worktree was changed in the meantime, so nothing was removed.');
      await drop(run, layout, store, ticket);
    });
  },
};

async function withStore(layout: Layout, work: (store: Store) => Promise<void>): Promise<void> {
  // Opening the store would make one.
  if (!existsSync(layout.state)) throw new Error('The factory has no ticket yet. Nothing was changed.');
  const store = openStore(layout);
  try {
    await work(store);
  } finally {
    store.close();
  }
}
