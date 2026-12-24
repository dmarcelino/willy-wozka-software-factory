import pins from '../../pins.json';
import type { CodexSignIn } from '../agents.ts';
import type { Usage } from '../state/usage.ts';

// What Archon and a Codex in a sandbox may say to each other: docs/sandboxes.md. Both write JSON-RPC, a message per line.
// An agent can put another program in the place of Codex, so only what is on the lists passes, and it is written again.

/** The requests of Archon that go in, each with the fields that do. Any other request gets an error. */
export const TO_CODEX: Readonly<Record<string, readonly string[]>> = {
  'config/read': ['cwd'],
  'mcpServerStatus/list': ['threadId', 'detail', 'cursor'],
  'thread/start': ['cwd', 'sandbox', 'approvalPolicy', 'model', 'config'],
  'thread/resume': ['threadId', 'cwd', 'sandbox', 'approvalPolicy', 'model', 'config', 'excludeTurns'],
  'thread/fork': ['threadId', 'cwd', 'sandbox', 'approvalPolicy', 'model', 'config', 'excludeTurns'],
  'turn/start': ['threadId', 'input', 'effort', 'outputSchema'],
  'turn/steer': ['threadId', 'expectedTurnId', 'input'],
  'turn/interrupt': ['threadId', 'turnId'],
};

/** The notifications of Codex that Archon gets: those it reads, except how much of an account is used. */
export const TO_ARCHON: readonly string[] = [
  'error', 'item/started', 'item/completed', 'thread/tokenUsage/updated', 'mcpServer/startupStatus/updated', 'turn/started', 'turn/completed',
];

/** Of the settings that Archon gives a conversation. They win over the arguments, so nothing else goes in. */
const SETTINGS: readonly string[] = ['sandbox_workspace_write', 'model_reasoning_effort', 'skills'];
const NAMES_FOLDER: readonly string[] = ['config/read', 'thread/start', 'thread/resume', 'thread/fork'];
/** Archon asks for the next page as long as there is one. */
const PAGES = 20;
/** A program in the place of Codex can name as many conversations as it likes. */
const CONVERSATIONS = 200;
/** What JSON-RPC has for a method that is not known. */
const NOT_KNOWN = -32601;
/** The factory's own question. Archon's have numbers. */
const OWN = 'wozka';

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {});
const only = (fields: Fields, names: readonly string[]): Fields => Object.fromEntries(names.filter(name => fields[name] !== undefined).map(name => [name, fields[name]]));

/** What to do with a line: pass `on` on, or answer whoever wrote it with `back`. Neither: it is left out. */
export interface Passed {
  on?: string;
  back?: string;
}

/** The factory asks it before Archon's first request, and keeps the answer. Codex wants both before anything else. */
export const HELLO = [
  { id: OWN, method: 'initialize', params: { clientInfo: { name: 'wozka', title: 'Wozka', version: pins.codex.version }, capabilities: null } },
  { method: 'initialized' },
].map(message => JSON.stringify(message));

/** One conversation between Archon and Codex, as the factory lets it through. */
export class CodexTalk {
  /** The folder that Archon named, as it wrote it. Undefined until then, and nothing goes in before. */
  folder: string | undefined;
  /** Which sign-in it works with, for what to do when OpenAI refuses it. */
  signIn: CodexSignIn | undefined;
  /** Whether the turn that Archon asked for has ended, in whatever way. */
  completed = false;
  private readonly open = new Map<number, string>();
  private readonly count = new Tokens();
  private pages = 0;
  private resetsAt: string | undefined;

  /** The tokens of this step. None when nothing was reported. */
  get usage(): Usage | undefined {
    return this.count.usage;
  }

  /** Throws when Archon names another folder than before. */
  fromArchon(line: string): Passed {
    const { id, method, params } = messageOf(line) ?? {};
    // Archon says `initialized`, which the factory says itself, and nothing else without an id.
    if (typeof id !== 'number' || typeof method !== 'string') return {};
    const refuse = (message: string): Passed => ({ back: JSON.stringify({ id, error: { code: NOT_KNOWN, message } }) });
    // Archon asks both before it names a folder, also when there will be no step.
    if (method === 'initialize') return { back: JSON.stringify({ id, result: { userAgent: `wozka/${pins.codex.version}`, codexHome: '/home/agent/.codex', platformFamily: 'unix', platformOs: 'linux' } }) };
    if (method === 'account/read') return { back: JSON.stringify({ id, result: { account: null, requiresOpenaiAuth: false } }) };
    if (!Object.hasOwn(TO_CODEX, method)) return refuse(`The factory does not pass ${method} on to a sandbox`);

    const given = fieldsOf(params);
    if (NAMES_FOLDER.includes(method)) {
      if (typeof given.cwd !== 'string') return refuse(`${method} names no folder`);
      if (this.folder !== undefined && this.folder !== given.cwd) throw new Error(`Archon named two folders in one step of Codex: ${this.folder} and ${given.cwd}. The step was ended.`);
      this.folder = given.cwd;
    }
    if (this.folder === undefined) return refuse(`${method} came before a folder was named`);
    const passed = only(given, TO_CODEX[method]!);
    if (method.startsWith('thread/')) {
      // The sandbox of the ticket is the boundary, and nobody is there to answer a question.
      if (given.sandbox !== 'danger-full-access' || given.approvalPolicy !== 'never') return refuse('A step of the factory runs Codex with sandbox: danger-full-access and approvalPolicy: never');
      passed.config = settingsOf(given.config);
    }
    if (method === 'turn/start') this.count.begin();
    this.open.set(id, method);
    return { on: JSON.stringify({ id, method, params: passed }) };
  }

  fromSandbox(line: string): Passed {
    const message = messageOf(line);
    if (message === undefined) return {};
    const { id, method } = message;
    if (typeof method !== 'string') return this.answer(message);
    // Archon would carry out the call of a tool on this machine. It answers all others with an error too.
    if (id !== undefined) return { back: JSON.stringify({ id, error: { code: NOT_KNOWN, message: `The factory does not pass ${method.slice(0, 100)} on from a sandbox` } }) };
    const params = fieldsOf(message.params);
    if (method === 'account/rateLimits/updated') this.resetsAt = resetOf(params.rateLimits);
    if (!TO_ARCHON.includes(method)) return {};
    if (method === 'thread/tokenUsage/updated') this.count.add(params);
    if (method === 'turn/completed') this.completed = true;
    const reported = method === 'error' || method === 'turn/completed' ? this.explained(params) : params;
    const on = JSON.stringify({ method, params: reported });
    return { on: reported === params ? on : textWithoutKeys({ method, params: reported }) };
  }

  /** Only to a question of Archon's that is open, and once. */
  private answer({ id, result, error }: Fields): Passed {
    const method = typeof id === 'number' ? this.open.get(id) : undefined;
    if (method === undefined) return {};
    this.open.delete(id as number);
    if (error !== undefined) return { on: textWithoutKeys({ id, error }) };
    const { model } = fieldsOf(result);
    if (method.startsWith('thread/') && typeof model === 'string') this.count.model = model.slice(0, 200);
    if (method === 'mcpServerStatus/list' && ++this.pages >= PAGES) return { on: JSON.stringify({ id, result: { ...fieldsOf(result), nextCursor: null } }) };
    return { on: JSON.stringify({ id, result }) };
  }

  /** A refusal of OpenAI, with the time that Codex reported apart from it, or with what to do. Always a new object. */
  private explained(params: Fields): Fields {
    const at = (holder: Fields): Fields => {
      const error = fieldsOf(holder.error);
      const more =
        error.codexErrorInfo === 'usageLimitExceeded' ? (this.resetsAt === undefined ? NO_RESET : `The limit of the OpenAI account resets at ${this.resetsAt}.`)
        : isRefusedSignIn(error.codexErrorInfo) && this.signIn !== undefined ? SIGN_IN_AGAIN[this.signIn]
        : undefined;
      return more === undefined ? { ...holder } : { ...holder, error: { ...error, message: `${String(error.message)} ${more}` } };
    };
    return params.turn === undefined ? at(params) : { ...params, turn: at(fieldsOf(params.turn)) };
  }
}

/** Codex names both cases in the same way. */
const NO_RESET = 'The limit of the OpenAI account is reached, or it has no credit left. Codex reported no time of a reset.';

/** sbx has one place for both, and takes the key when both are there, also where only the plan works. */
const SIGN_IN_AGAIN: Readonly<Record<CodexSignIn, string>> = {
  chatgpt: 'OpenAI refused the sign-in to your ChatGPT plan that sbx has. An API key that is stored too is used in its place: remove it with sbx secret rm openai, and sign in again with sbx secret set openai --oauth.',
  'api-key': 'OpenAI refused the API key that sbx has. Store one that is valid: sbx secret set openai.',
};

/** Why a step of Codex did not start, `src/sandbox/codex-step.ts`. */
export const NOT_STARTED = {
  off: 'The machine configuration has no key `codex`, so Codex is off and the step was not run. To use it: wozka config set codex chatgpt, or api-key.',
  unnamed: 'No step of this workflow names `provider: codex`, so the step was not run. A `model` that stands for a model of Codex does not tell the factory.',
  settings: 'Codex was not started: its settings in /etc/codex of the sandbox could not be removed, and they can switch on what the factory switches off.',
} as const;

const REASONS = [...Object.values(NOT_STARTED), ...Object.values(SIGN_IN_AGAIN), NO_RESET];
const RESET = /The limit of the OpenAI account resets at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\./;

/**
 * The factory's own sentence for a failed step of Codex, when the text has one. Never any other words of the text. In a run without a
 * step for Codex, only that one started all the same.
 */
export const codexReasonIn = (text: string, runsCodex: boolean): string | undefined =>
  runsCodex ? (RESET.exec(text)?.[0] ?? REASONS.find(reason => text.includes(reason))) : text.includes(NOT_STARTED.unnamed) ? NOT_STARTED.unnamed : undefined;

const isRefusedSignIn = (info: unknown): boolean =>
  info === 'unauthorized' || Object.values(fieldsOf(info)).some(about => fieldsOf(about).httpStatusCode === 401);

/** OpenAI repeats the start and the end of a key that it refuses. */
export const withoutKeys = (text: string): string => text.replace(/\bsk-[\w*-]{6,}/g, 'sk-…');
/** A message as JSON. Each text in it by itself: in JSON, a line break before a key is a letter. */
const textWithoutKeys = (message: Fields): string => JSON.stringify(message, (_, value: unknown) => (typeof value === 'string' ? withoutKeys(value) : value));

/**
 * The settings of a conversation that go in. Archon switches off the servers that the folder's own settings name, and
 * fails the step when one runs. A server of its own does not go in: no workflow of the factory can name one.
 */
function settingsOf(config: unknown): Fields {
  const given = fieldsOf(config);
  const servers = Object.entries(fieldsOf(given.mcp_servers)).filter(([, server]) => Bun.deepEquals(server, { enabled: false }));
  return {
    ...only(given, SETTINGS),
    ...(servers.length > 0 && { mcp_servers: Object.fromEntries(servers) }),
    features: { ...only(fieldsOf(given.features), ['multi_agent']), apps: false, plugins: false },
    web_search: 'disabled',
  };
}

function messageOf(line: string): Fields | undefined {
  try {
    const message: unknown = JSON.parse(line);
    return typeof message === 'object' && message !== null && !Array.isArray(message) ? (message as Fields) : undefined;
  } catch {
    return undefined;
  }
}

/** When the last of the limits that are used up resets, as an ISO time. */
function resetOf(limits: unknown): string | undefined {
  const { primary, secondary } = fieldsOf(limits);
  const full = [primary, secondary].map(fieldsOf).filter(({ usedPercent }) => typeof usedPercent === 'number' && usedPercent >= 100);
  const last = Math.max(...full.map(({ resetsAt }) => (typeof resetsAt === 'number' ? resetsAt * 1000 : NaN)));
  return Number.isFinite(last) && Math.abs(last) < 8.64e15 ? new Date(last).toISOString() : undefined;
}

const COUNTS = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens'] as const;
type Counts = Record<(typeof COUNTS)[number], number>;
const ofEach = (value: (name: keyof Counts) => number): Counts => Object.fromEntries(COUNTS.map(name => [name, value(name)])) as Counts;

/**
 * The tokens of one step, from what Codex says of each conversation: its total so far, and its last request. Those of
 * subagents have a count of their own.
 */
class Tokens {
  model = '';
  private begun = false;
  private readonly conversations = new Map<string, { base: Counts; total: Counts; before: Counts }>();

  /** From now on the figures are of this step. What came before is of an earlier turn, which Codex repeats. */
  begin(): void {
    this.begun = true;
  }

  add({ threadId, tokenUsage }: Fields): void {
    const { total: totalOf, last: lastOf } = fieldsOf(tokenUsage);
    const [total, last] = [countsOf(totalOf), countsOf(lastOf)];
    if (typeof threadId !== 'string' || total === undefined || last === undefined) return;
    const known = this.conversations.get(threadId);
    if (known === undefined && this.conversations.size >= CONVERSATIONS) return;
    const none = ofEach(() => 0);
    if (!this.begun) return void this.conversations.set(threadId, { base: total, total, before: none });
    const start = ofEach(name => Math.max(0, total[name] - last[name]));
    if (known === undefined) return void this.conversations.set(threadId, { base: start, total, before: none });
    // It began to count again, as after it made a long conversation shorter.
    const again = COUNTS.some(name => total[name] < known.total[name]);
    const before = again ? ofEach(name => known.before[name] + known.total[name] - known.base[name]) : known.before;
    this.conversations.set(threadId, { base: again ? start : known.base, total, before });
  }

  get usage(): Usage | undefined {
    const used = ofEach(name => [...this.conversations.values()].reduce((sum, { base, total, before }) => sum + before[name] + total[name] - base[name], 0));
    // What was read from a cache or written to it is part of the input there, and beside it in the factory's columns.
    const usage = {
      model: this.model || 'codex', input: Math.max(0, used.inputTokens - used.cachedInputTokens - used.cacheWriteInputTokens),
      output: used.outputTokens, cacheRead: used.cachedInputTokens, cacheWrite: used.cacheWriteInputTokens,
    };
    const counts = [usage.input, usage.output, usage.cacheRead, usage.cacheWrite];
    return counts.every(Number.isSafeInteger) && counts.some(count => count > 0) ? usage : undefined;
  }
}

/** Undefined when one of the figures is no count. */
function countsOf(value: unknown): Counts | undefined {
  const given = fieldsOf(value);
  const counts = ofEach(name => (given[name] ?? 0) as number);
  return COUNTS.every(name => Number.isSafeInteger(counts[name]) && counts[name] >= 0) ? counts : undefined;
}

/**
 * How Codex is started in a sandbox, after its path. These win over the files of the
 * repo and of the home folder, but not over `/etc/codex`, which `src/sandbox/codex-step.ts` clears. The folder has to be one that it trusts:
 * in another, it leaves out `AGENTS.md`.
 */
export function codexArguments(folder: string, signIn: CodexSignIn): string[] {
  const text = JSON.stringify;
  const settings = [
    'web_search="disabled"', 'features.plugins=false', 'features.apps=false', 'analytics.enabled=false', 'feedback.enabled=false', 'check_for_update_on_startup=false',
    `projects={${text(folder)}={trust_level="trusted"}}`,
    // For a plan, a provider of our own, as Docker's kit for Codex has it: sbx puts the sign-in in the place of the token.
    ...(signIn === 'api-key'
      ? ['forced_login_method="api"']
      : ['model_provider="wozka"', `model_providers.wozka={name="OpenAI",base_url="https://chatgpt.com/backend-api/codex",wire_api="responses",experimental_bearer_token=${text(PLACEHOLDER)},requires_openai_auth=false,supports_websockets=false}`]),
  ];
  return ['app-server', ...settings.flatMap(setting => ['-c', setting])];
}

/** What a sandbox has in the place of the developer's sign-in. */
export const PLACEHOLDER = 'proxy-managed';
