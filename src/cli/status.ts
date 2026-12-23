import { existsSync } from 'node:fs';
import { type FactoryStatus, factoryStatus, type LimitStatus, type PlanStatus, type RunStatus, type TicketLine, type TicketStatus, ticketStatus, type Waits } from '../control/status.ts';
import { askedFor } from '../control/requests.ts';
import { HOLD_KEYS, HOLD_WORDS } from '../state/plan.ts';
import type { Usage } from '../state/usage.ts';
import { factoryIn } from './approvals.ts';
import { command } from './command.ts';

export const status = command({
  name: 'status',
  summary: 'See what the factory does, and what it waits for',
  details:
    'Without a ticket: whether wozka watch runs, how much of your Claude plan was used when last read, with the budget and what it holds, each ticket that has not ended with its latest run and what it waits for, and the requests that wait for you. ' +
    'With one: its runs, its pause, the events that nothing was done for yet, the tokens it used, for each run and in total, and its web addresses. ' +
    'It reads this machine only, asks GitHub and Jira nothing, and changes nothing. The title and text of a ticket are not shown.',
  arguments: [{ name: 'ticket', optional: true, help: 'Its key, such as 12 or PLAT-7. When two repos have that one: github.com/acme/webshop/12' }],
  options: { json: { type: 'boolean', help: 'Answer in JSON' } },
  async run({ values, args: [name], context: { env, out } }) {
    const layout = factoryIn(env);
    const found = name === undefined ? factoryStatus(layout) : ticketStatus(layout, name);
    if (values.json) out(JSON.stringify(found, null, 2));
    else for (const line of 'tickets' in found ? describeFactory(found, layout.config, existsSync(layout.state)) : describeTicket(found)) out(line);
    return 0;
  },
});

const time = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
const watchState = (watching: boolean): string => (watching ? 'wozka watch runs.' : 'wozka watch is not running, so nothing starts.');

function describeFactory({ watching, configuration, projects, plan, tickets, requests }: FactoryStatus, config: string, hasState: boolean): string[] {
  const names = projects.map(({ repos, jira }) => `  ${repos.join(', ')}${jira === undefined ? '' : ` (${jira})`}`);
  return [
    watchState(watching),
    ...(configuration === 'read' ? ['Projects:', ...names] : [configuration === 'missing' ? `There is no machine configuration yet: ${config}` : `The machine configuration has a mistake. See it with: wozka config show`]),
    ...describePlan(plan),
    '',
    ...(tickets.length > 0 ? tickets.flatMap(lines) : [hasState ? 'The factory has no open ticket.' : 'The factory has no ticket yet.']),
    ...(requests.length === 0
      ? []
      : ['', 'Requests that wait for you:', ...requests.flatMap(({ id, asks, confirm, reject, problem }) => [`  ${id}${problem === undefined ? '' : ` cannot be read. ${problem}`}`, ...(problem === undefined ? askedFor(asks, undefined, process.stdout.columns || 80) : []), `    ${[confirm, reject].filter(Boolean).join('   or   ')}`])]),
  ];
}

function describePlan({ five_hour, weekly, everRead, runs, held }: PlanStatus): string[] {
  const limit = (name: string, { budget, used, resetsAt, readAt }: LimitStatus) =>
    `  ${name} limit: ${used === undefined ? 'not known now' : `${used}% used when read at ${time(readAt!)}, resets at ${time(resetsAt!)}`}. Budget: ${budget}%`;
  return [
    'Claude plan:',
    ...(everRead ? [] : ['  How much of it is used is not known yet.']),
    limit('Five-hour', five_hour),
    limit('Weekly', weekly),
    `  Runs in the last 24 hours: ${runs.last24Hours}. Budget: ${runs.budget}`,
    ...(held === undefined ? [] : [`  No run starts before ${time(held.until)}, because of ${HOLD_WORDS[held.for]}: ${HOLD_KEYS[held.for]}`]),
  ];
}

const lines = ({ ticket, stage, run, pause, waitsFor }: TicketLine): string[] => [
  `${ticket}: ${stage}`,
  ...(run === undefined ? [] : [`  ${describeRun(run)}`]),
  ...(pause === undefined ? [] : [`  ${describePause(pause)}`]),
  `  Waits for ${describeWaits(waitsFor)}`,
];

const describeRun = ({ id, workflow, result, chose, by }: RunStatus): string => `Run ${id}: ${workflow} ${result}${chose === undefined ? '' : `, and chose ${chose}${by === undefined ? '' : ` by ${by}`}`}`;

const describePause = ({ reason, since, command: ends }: NonNullable<TicketLine['pause']>): string =>
  `Paused since ${time(since)}: more ${reason} than the limits allow. End the pause with: ${ends}`;

const describeWaits = ({ text, until, command: next }: Waits): string => `${text}${until === undefined ? '' : ` until ${time(until)}`}${next === undefined ? '' : `: ${next}`}`;

const number = (tokens: number): string => tokens.toLocaleString('en-US');

const describeUsage = ({ model, input, output, cacheRead, cacheWrite }: Usage): string => `${model}: ${number(input)} in, ${number(output)} out, ${number(cacheRead)} read from the cache, ${number(cacheWrite)} written to it`;

function describeTicket({ ticket, stage, since, address, repo, issue, pullRequests, pause, waitsFor, runs, waitingEvents, usage, watching }: TicketStatus): string[] {
  const list = (title: string, items: string[]) => (items.length === 0 ? [] : ['', title, ...items.map(item => `  ${item}`)]);
  return [
    `${ticket}: ${stage}, since ${time(since)}`,
    ...(address === undefined ? [] : [address]),
    ...(repo === undefined ? [] : [`Its code is in ${repo}`]),
    ...(issue === undefined ? [] : [`Linked to ${issue.key}: ${issue.address}`]),
    ...(pause === undefined ? [] : [describePause(pause)]),
    `Waits for ${describeWaits(waitsFor)}`,
    watchState(watching),
    ...list('Pull requests:', pullRequests.map(({ address: at, open }) => `${at}${open ? '' : ' (closed)'}`)),
    ...list('Runs:', runs.flatMap(run => [`${describeRun(run)} (${time(run.startedAt)}${run.endedAt === undefined ? '' : ` to ${time(run.endedAt)}`})`, ...run.usage.map(used => `  ${describeUsage(used)}`)])),
    ...list('Events that wait:', waitingEvents.map(({ kind, via, happenedAt }) => `${kind}${via === undefined ? '' : `, by ${via}`} (${time(happenedAt)})`)),
    ...list('Tokens used in total:', usage.map(describeUsage)),
  ];
}
