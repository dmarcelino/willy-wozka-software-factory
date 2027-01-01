import { WHAT } from '../cli/approvals.ts';
import { existsSync } from 'node:fs';
import { applyPlan, ACTIONS, type ConfigAction, planChange } from '../control/config-change.ts';
import { withoutAddresses } from '../control/errors.ts';
import { askApproval, askConfig, askDrop, type Asked, askResume, confirmCommand } from '../control/requests.ts';
import { shownConfig, type ShownSetting } from '../control/settings.ts';
import { mcpSource, type Source, sourceVariables } from '../control/source.ts';
import { startWork, type StartOptions } from '../control/start.ts';
import { factoryStatus, ticketStatus } from '../control/status.ts';
import { countsLine, watchRuns } from '../control/watching.ts';
import type { Layout } from '../layout.ts';
import { nameOf, ticketNamed } from '../sandbox/shell.ts';
import { approvalsOf } from '../state/approvals.ts';
import { findSandbox } from '../state/sandboxes.ts';
import { openStore, type Store } from '../state/store.ts';
import { Told } from '../told.ts';
import { visibleName } from '../visible.ts';
import { checkedRepo } from '../worktree/names.ts';
import type { Tool, ToolAnnotations, ToolArgument } from './protocol.ts';

// The tools of `wozka mcp`: docs/mcp.md. Each only translates to what src/control/ and the commands do. Whoever calls
// may have read a text of somebody else, so three things hold for every tool: an answer has no text of others and is
// built by naming its fields, what protects the factory only becomes a request, and none can confirm one.

export interface ToolOptions extends Pick<StartOptions, 'tokens' | 'address' | 'jiraTokens' | 'jiraAddress'> {
  /** The developer's factory. Asked at each call, so a session can start before the factory is installed. */
  layout: () => Layout;
  env: Readonly<Record<string, string | undefined>>;
  /** This program, for the tools that run a command of it. */
  self: readonly string[];
}

const READS: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const ACTS: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const ASKS: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const text = (description: string, more: Partial<ToolArgument> = {}): ToolArgument => ({ type: 'string', description, maxLength: 500, ...more });
const needed = (description: string, more: Partial<ToolArgument> = {}) => text(description, { required: true, ...more });

const TICKET = 'Its key, such as 12 or PLAT-7, or its full name, such as github.com/acme/webshop/12, which is needed when two projects have that key';
const NOT_TEXT = 'It never holds the title, text or comments of a ticket: they can be from anybody.';

export function toolsFor(options: ToolOptions): Tool[] {
  const { layout } = options;
  return [
    {
      name: 'status', title: 'Factory status', annotations: READS, acts: false,
      description: `Shows what the factory does: whether wozka watch runs, how much of the Claude plan was used when last read and what the budget holds, each open ticket with its stage, its latest run and what it waits for, and the requests that wait for the developer. With a ticket: its runs, pause, waiting events, token use and web addresses. ${NOT_TEXT}`,
      input: { ticket: text(`Only this ticket. ${TICKET}`) },
      run: async ({ ticket }) => ({ ...(ticket === undefined ? factoryStatus(layout()) : ticketStatus(layout(), ticket as string)) }),
    },
    {
      name: 'configuration', title: 'Factory configuration', annotations: READS, acts: false,
      description: 'Shows the settings of the factory on this machine with their values, and which are defaults. Email addresses and the extra fields of required Jira tickets are left out.',
      input: {},
      run: async () => configurationOf(layout()),
    },
    {
      name: 'approvals', title: 'Approved repos', annotations: READS, acts: false,
      description: 'Lists what the developer approved of repos: files that can act on this machine. Only the kind, the date and a fingerprint, not the files.',
      input: { repo: text('Only of this repo, such as github.com/acme/webshop') },
      run: async ({ repo }) => approvalsIn(layout(), repo as string | undefined),
    },
    {
      name: 'shell_command', title: 'Command for a shell', annotations: READS, acts: false,
      description: 'Gives the command that opens a shell in the sandbox of a ticket. The developer runs it in their own terminal. This starts nothing.',
      input: { ticket: needed(TICKET) },
      run: async ({ ticket }) =>
        withStore(layout(), store => {
          const found = ticketNamed(store, ticket as string);
          if (findSandbox(store, found, 'work') === undefined) throw new Told(`Ticket ${nameOf(found)} has no sandbox. It gets one when the factory works on it`);
          return { command: `wozka shell ${nameOf(found)}`, next: 'The developer runs this in their own terminal.' };
        }),
    },
    {
      name: 'start_work', title: 'Start work', annotations: { ...ACTS, idempotentHint: true }, acts: true,
      description:
        'Starts work on an open issue or pull request of a configured project, as if the developer had labelled it. The factory then triages it and can open a pull request, with the title, text and comments that it has now as its instructions. ' +
        `Use it only for work that the developer named. ${NOT_TEXT}`,
      input: { work: needed('github.com/acme/webshop/12, the web address of an issue or a pull request, the key of a Jira issue such as PLAT-7, or a number alone when one repo is configured') },
      run: async ({ work }, { client, signal }) => {
        const { tokens, address, jiraTokens, jiraAddress } = options;
        const at = layout();
        const store = openStore(at);
        try {
          const { result, ticket, url, stage, watching } = await startWork({ tokens, address, jiraTokens, jiraAddress, layout: at, store, source: mcpSource(client), signal }, work as string);
          return { result: result === 'open' ? 'it is a ticket already' : 'started', ticket: nameOf(ticket), address: url, stage, watching };
        } finally {
          store.close();
        }
      },
    },
    {
      name: 'start_spec', title: 'Start a spec', annotations: ACTS, acts: true,
      description:
        'Makes a worktree and a sandbox for a spec that the developer writes, and gives its folder. Write an OpenSpec change there under openspec/changes/, and change nothing outside openspec/. Then call hand_off_spec. This can take minutes. ' +
        'A name is used once in a repo.',
      input: {
        repo: needed('The repo, such as github.com/acme/webshop'),
        name: needed('A plain name for the spec, such as export-orders, with at most 40 characters', { maxLength: 40 }),
        ticket: text('The key of an issue in Jira to link to the work, such as PLAT-7'),
      },
      run: ({ repo, name, ticket }, call) => runSpec(options, call, ['start', ...(ticket === undefined ? [] : [`--ticket=${ticket as string}`])], [repo as string, name as string], ['repo', 'ticket', 'branch', 'folder', 'issue']),
    },
    {
      name: 'hand_off_spec', title: 'Hand a spec over', annotations: ACTS, acts: true,
      description: 'Commits what changed under openspec/ in the worktree of a spec, checks that it is complete enough, and hands it over. The factory then builds it and opens a pull request. Use it only when the developer agrees with the spec.',
      input: { name: needed('The name of the spec, such as export-orders. When two repos have one of that name: github.com/acme/webshop/export-orders') },
      run: ({ name }, call) => runSpec(options, call, ['hand-off'], [name as string], ['repo', 'ticket', 'change', 'commit', 'committed', 'again', 'watching']),
    },
    {
      name: 'change_configuration', title: 'Change a setting', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }, acts: true,
      description:
        'Changes one setting of the factory on this machine. interval, status.started and status.review change at once. Every other setting protects the factory, so for it this only records a request, and the developer sees the change and confirms it in a terminal. The tool configuration shows the keys.',
      input: {
        action: needed('set gives a value, add adds one value to a list, and remove takes one value out of a list, or the whole setting without a value', { enum: ACTIONS }),
        key: needed('The setting, such as interval, people or limits.runs.hour'),
        value: text('A list or a map is written in YAML, such as [In Review, QA]. For remove from people: the login. From triage.rules: the position from 1', { maxLength: 2_000 }),
        project: text('For a setting of a project, when there is more than one: one of its repos, or the key of its Jira project'),
      },
      run: async ({ action, key, value, project }, { client }) => {
        const at = layout();
        const change = { action: action as ConfigAction, key: key as string, value: value as string | undefined, project: project as string | undefined };
        const plan = planChange(at.config, change);
        if (plan === undefined) return { result: 'nothing to change: it is like that already' };
        const source = mcpSource(client);
        if (plan.security) {
          const asked = await askConfig(at, change, source);
          return asked === undefined ? { result: 'nothing to change: it is like that already' } : { ...waits(asked), ...(plan.addedRepos.length > 0 && { ci: CI_LATER }) };
        }
        await applyPlan(plan, { layout: at, source });
        return { result: 'changed', key: plan.change.key, counts: countsLine(plan.setting.counts, watchRuns(at)) };
      },
    },
    {
      name: 'request_approval', title: 'Ask for the approval of a repo', annotations: ASKS, acts: true,
      description: 'Asks the developer to look at the files of a repo that can act on this machine, and to approve them. It approves nothing.',
      input: { what: needed('A repo, such as github.com/acme/webshop, or a ticket, to include the files in its worktree'), base: text('For a repo: the branch to look at. By default its default branch') },
      run: async ({ what, base }, { client }) => waits(await askApproval(layout(), { what: what as string, base: base as string | undefined }, mcpSource(client))),
    },
    {
      name: 'request_resume', title: 'Ask to end a pause', annotations: ASKS, acts: true,
      description: 'Asks the developer to end the pause of a ticket that the factory paused, because it ran or commented on it more often than the limits allow. The ticket stays paused until they confirm it.',
      input: { ticket: needed(TICKET) },
      run: async ({ ticket }, { client }) => waits(await askResume(layout(), ticket as string, mcpSource(client))),
    },
    {
      name: 'request_spec_drop', title: 'Ask to drop a spec', annotations: ASKS, acts: true,
      description: 'Asks the developer to end a spec that has no pull request yet, which removes its worktree, its sandbox and its branch. Nothing is removed until they confirm it.',
      input: { name: needed('The name of the spec, such as export-orders. When two repos have one of that name: github.com/acme/webshop/export-orders') },
      run: async ({ name }, { client }) => waits(await askDrop(layout(), name as string, mcpSource(client))),
    },
  ];
}

/** The answer of every tool that only asks. */
/** Not what the check finds: the session may not be able to read that repo. */
const CI_LATER = 'What the CI of an added repo gives to code that nobody read is checked when the developer confirms this, and shown to them.';

const waits = ({ id, asks, again }: Asked) => ({
  result: 'nothing was changed: a request waits for the developer', request: id, asks: withoutAddresses(asks), askedBefore: again,
  confirm: confirmCommand(id), next: 'Tell the developer to run this in their own terminal. Only they can confirm it.',
});

/** The settings by name. What is not here is not given, so a new setting is left out until somebody adds it. */
const GIVEN: ReadonlySet<string> = new Set([
  'interval', 'trigger.label', 'trigger.mode', 'labels.approved', 'limits.runs.hour', 'limits.runs.day', 'limits.comments.hour', 'limits.comments.day', 'parallel', 'budget.five_hour', 'budget.weekly', 'budget.runs', 'codex', 'author.name',
  'repo', 'repos', 'submodules', 'tracker.jira', 'tracker.project', 'people', 'inform', 'tickets.required', 'tickets.type', 'tickets.components', 'status.started', 'status.review', 'triage.rules', 'triage.default', 'ci_secrets', 'ci_rights', 'ci_runners',
]);

function configurationOf(layout: Layout) {
  const { settings, projects } = shownConfig(layout.config);
  const given = (all: readonly ShownSetting[]) =>
    all.filter(({ key }) => GIVEN.has(key) || key.startsWith('apps.')).map(({ key, value, default: isDefault }) => ({ key, value: key === 'people' ? loginsOf(value) : plain(value), default: isDefault }));
  return {
    settings: given(settings),
    jiraSites: settings.filter(({ key }) => key.startsWith('jira.')).map(({ key }) => key.slice('jira.'.length)),
    projects: projects.map(({ repos, settings: own }) => ({ repos, settings: given(own) })),
  };
}

const loginsOf = (people: unknown) => (people as (string | { github: string })[]).map(person => (typeof person === 'string' ? person : person.github));

/** Each text by itself, safe to read: a name can be written as an address, and hold what cannot be seen. */
function plain(value: unknown): unknown {
  if (typeof value === 'string') return withoutAddresses(visibleName(value));
  if (Array.isArray(value)) return value.map(plain);
  return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value).map(([key, its]) => [key, plain(its)])) : value;
}

function approvalsIn(layout: Layout, repo: string | undefined) {
  let wanted: string | undefined;
  try {
    wanted = repo === undefined ? undefined : checkedRepo(repo);
  } catch (error) {
    throw new Told((error as Error).message);
  }
  if (!existsSync(layout.state)) return { approvals: [] };
  return withStore(layout, store => ({ approvals: approvalsOf(store, wanted).map(({ repo, kind, approvedAt, content }) => ({ repo, files: WHAT[kind], approvedAt, fingerprint: content })) }));
}

function withStore<T>(layout: Layout, work: (store: Store) => T): T {
  // Opening the store would make one.
  if (!existsSync(layout.state)) throw new Told('The factory has no ticket yet.');
  const store = openStore(layout);
  try {
    return work(store);
  } finally {
    store.close();
  }
}

/** The most that a spec command prints. */
const MAX_OUTPUT = 256 * 1024;

/**
 * `wozka spec` as a process of its own, in its own process group: a client that ends this server, or kills its group,
 * leaves no half-made worktree or sandbox. A cancelled call ends it as Ctrl-C does, and it cleans up. Only the fields
 * that are named here are passed on.
 */
async function runSpec({ self, env, layout }: ToolOptions, { signal, client }: { signal: AbortSignal; client: string }, action: readonly string[], args: readonly string[], fields: readonly string[]) {
  const at = layout();
  const source: Source = mcpSource(client);
  const child = Bun.spawn([...self, 'spec', '--json', ...action, '--', ...args], {
    cwd: at.home, env: { ...env, WOZKA_HOME: at.home, ...sourceVariables(source) }, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', detached: true,
  });
  const stop = () => child.kill('SIGTERM');
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    const [said] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    const answer = said.length <= MAX_OUTPUT ? parsed(said) : undefined;
    if (typeof answer?.error === 'string') throw new Told(answer.error);
    if (child.exitCode !== 0 || answer === undefined) throw new Error('wozka spec gave no answer');
    return Object.fromEntries(fields.filter(field => answer[field] !== undefined).map(field => [field, answer[field]]));
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

function parsed(said: string): Record<string, unknown> | undefined {
  try {
    const found: unknown = JSON.parse(said);
    return typeof found === 'object' && found !== null ? (found as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
