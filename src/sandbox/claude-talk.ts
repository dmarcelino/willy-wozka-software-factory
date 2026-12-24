import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Usage } from '../state/usage.ts';

// What Archon and Claude Code say to each other, as far as the factory changes it. Archon's side runs on this
// machine and the other side in a sandbox, so nothing that comes from there is taken at its word.

/** Asks for nothing, and a check by a model decides about each command. An organization cannot forbid it as it can the bypass mode. */
const MODE = 'auto';
const BYPASS = 'bypassPermissions';
const BYPASS_OPTIONS = ['--allow-dangerously-skip-permissions', '--dangerously-skip-permissions'];

/** The variables with which Archon's SDK tells Claude Code how to talk. Everything else stays outside. */
const PASSED_ON = [
  'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SDK_READS_SESSION_STATE', 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS',
  'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS',
];

/** The variables of Claude Code in a sandbox. */
export function claudeEnvironment(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return {
    ...Object.fromEntries(PASSED_ON.flatMap(name => (env[name] === undefined ? [] : [[name, env[name]]]))),
    // On top of the block of their address.
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  };
}

/** Archon's arguments for Claude Code in a sandbox that has only `folder`. Throws when one names another file of this machine. */
export function claudeArguments(args: readonly string[], folder: string): string[] {
  const changed: string[] = [];
  for (const [index, arg] of args.entries()) {
    if (BYPASS_OPTIONS.includes(arg)) continue;
    const [, option, value] = /^(--[a-z-]+)=(.*)$/s.exec(arg) ?? [];
    assertInside(value ?? arg, folder);
    if (option === '--permission-mode' && value === BYPASS) changed.push(`${option}=${MODE}`);
    else if (args[index - 1] === '--permission-mode' && arg === BYPASS) changed.push(MODE);
    else if (option === '--settings') changed.push(`${option}=${settingsFor(value!)}`);
    else if (args[index - 1] === '--settings') changed.push(settingsFor(arg));
    else changed.push(arg);
  }
  return changed;
}

function assertInside(value: string, folder: string): void {
  if (!/^(\/|\.\.?\/)/.test(value) || value.length > 4096) return;
  const path = resolve(folder, value);
  if (!existsSync(path)) return;
  const real = realpathSync(path);
  if (real !== folder && !real.startsWith(`${folder}/`)) {
    throw new Error(`Claude Code was started with the file ${value} of this machine. A sandbox does not have it, so the step was not started.`);
  }
}

function settingsFor(text: string): string {
  let settings: { permissions?: { defaultMode?: unknown } } | null;
  try {
    settings = JSON.parse(text);
  } catch {
    return text;
  }
  if (settings?.permissions?.defaultMode !== BYPASS) return text;
  return JSON.stringify({ ...settings, permissions: { ...settings.permissions, defaultMode: MODE } });
}

/** Whether the two talk in messages. Otherwise Claude Code is asked one thing and answers in text. */
export const isTalk = (args: readonly string[]): boolean => / --output-format[ =]stream-json( |$)/.test(` ${args.filter(arg => arg.length < 100).join(' ')}`);

/** The conversation that is continued, or undefined. */
export function continued(args: readonly string[]): string | undefined {
  const index = args.findIndex(arg => /^(--resume|-r)(=|$)/.test(arg));
  const id = args[index]?.includes('=') ? args[index]!.slice(args[index]!.indexOf('=') + 1) : args[index + 1];
  return index >= 0 && id !== undefined && /^[0-9a-f-]{36}$/i.test(id) ? id : undefined;
}

type Message = Record<string, unknown>;

/** The limit at which Claude Code ended a step, or began to use paid extra usage. Both are as it said them: a program in a sandbox can say anything. */
export interface MetLimit {
  /** Such as `five_hour`, `seven_day` or `seven_day_opus`. Undefined when none of the plan was named, as when requests are throttled. */
  type: string | undefined;
  /** An ISO time. */
  resetsAt: string | undefined;
}

/** Looks at every message between Archon and a Claude Code in a sandbox. */
export class Talk {
  /** `stopsAtLimit`: whether the step ends at a limit of the plan. Otherwise Archon gets what is said about one, as anything else. */
  constructor(private readonly stopsAtLimit = false) {}

  private readonly asked = new Set<string>();
  /** Claude Code is in the middle of its work. */
  busy = false;
  /** The last message with what was used so far. */
  result: Message | undefined;
  /**
   * Claude Code's word that it waits for more, which is not passed on. Archon takes it for the end of the step and
   * looks at nothing after it, so it may only have it when the sandbox was stopped and checked.
   */
  idle: string | undefined;
  /** Archon would end the step here. */
  finished = false;
  /** Set once the step met a limit. From then on, nothing more is passed on. */
  limit: MetLimit | undefined;
  /** What Claude Code last said of a limit that refused a request. */
  private refused: MetLimit | undefined;
  /** What it said about a limit, kept until it is known whether the step ends at it. */
  private kept: string[] = [];
  /** What Archon knows of the work in the background. It ends no step before that is done. */
  private readonly tasks = { live: new Set<unknown>(), seen: new Set<unknown>(), hidden: new Set<unknown>() };

  /** What to send on for a line of Archon, and what to answer it at once. */
  fromArchon(line: string): { on?: string; back?: string } {
    const message = parsed(line);
    if (message === undefined) return { on: line };
    if (message.type === 'user') this.busy = true;
    if (message.type !== 'control_request') return { on: line };
    const id = String(message.request_id);
    const request = message.request as Message | undefined;
    if (request?.subtype === 'get_settings') {
      // Archon would run the `apiKeyHelper` in the answer, on this machine.
      const error = 'The factory does not ask a sandbox for settings';
      return { back: JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: id, error } }) };
    }
    this.asked.add(id);
    if (request?.subtype !== 'set_permission_mode' || request.mode !== BYPASS) return { on: line };
    return { on: JSON.stringify({ ...message, request: { ...request, mode: MODE } }) };
  }

  /** What Archon gets for a line from the sandbox, which can be several lines. Undefined when it gets nothing. */
  fromSandbox(line: string): string | undefined {
    const message = parsed(line);
    if (message === undefined || this.limit !== undefined) return undefined;
    if (message.type === 'control_response') {
      // Only an answer to what was asked there, and only one.
      const { request_id } = (message.response ?? {}) as Message;
      if (typeof request_id !== 'string' || !this.asked.delete(request_id)) return undefined;
    }
    if (message.type === 'assistant') this.busy = true;
    if (message.type === 'result') {
      this.busy = false;
      this.result = message;
      this.reported = true;
    }
    // Written again, so that Archon cannot read another message in it than was looked at here: it also ends lines at these two.
    const written = JSON.stringify(message).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
    if (message.type === 'rate_limit_event' || message.type === 'assistant' || message.type === 'result') return this.unlessAtLimit(message, written);
    if (message.type !== 'system') return written;
    this.follow(message);
    if (message.subtype !== 'session_state_changed') return written;
    if (message.state === 'running') {
      this.reported = false;
      this.idle = undefined;
    }
    if (message.state !== 'idle') return written;
    this.idle = written;
    this.finished ||= this.reported && this.tasks.live.size === 0 && this.tasks.seen.size === 0;
    return undefined;
  }

  /**
   * Keeps from Archon what says that a limit was reached, which it would answer with waiting or trying again. When the work
   * goes on after all, Archon gets it with the next message.
   */
  private unlessAtLimit(message: Message, written: string): string | undefined {
    if (!this.stopsAtLimit) return written;
    if (message.type === 'rate_limit_event') {
      const info = (typeof message.rate_limit_info === 'object' && message.rate_limit_info !== null ? message.rate_limit_info : {}) as Message;
      const met = { type: typeof info.rateLimitType === 'string' ? info.rateLimitType : undefined, resetsAt: secondsToIso(info.resetsAt) };
      if (info.isUsingOverage === true || info.overageInUse === true) {
        this.limit = met;
        return undefined;
      }
      if (info.status !== 'rejected') return written;
      this.refused = met;
      this.kept.push(written);
      return undefined;
    }
    // A subagent's: it says nothing of whether the agent itself goes on, and can come between the agent's error and the result.
    const isMain = typeof message.parent_tool_use_id !== 'string';
    if (message.type === 'assistant' && message.error === 'rate_limit') {
      this.kept.push(written);
      if (isMain) this.throttled = true;
      return undefined;
    }
    if (!isMain) return written;
    if (message.type === 'result' && message.is_error === true && this.throttled) {
      this.limit = this.refused ?? { type: undefined, resetsAt: undefined };
      return undefined;
    }
    this.throttled = false;
    this.refused = undefined;
    return [...this.kept.splice(0), written].join('\n');
  }

  /** The last message of the agent says that a request was refused for a limit. */
  private throttled = false;

  /** What was kept, for a step that ended without a result. */
  rest(): string[] {
    return this.limit === undefined ? this.kept.splice(0) : [];
  }

  /** There was a result since Claude Code last began to work. */
  private reported = false;

  /** Keeps count of the work in the background by Archon's own rules (`stream.ts` of its provider for Claude). */
  private follow(message: Message): void {
    const { live, seen, hidden } = this.tasks;
    const { subtype, task_id: id } = message;
    if (subtype === 'background_tasks_changed' && Array.isArray(message.tasks)) {
      live.clear();
      for (const task of message.tasks as (Message | null)[]) {
        if (task?.ambient) hidden.add(task.task_id);
        else for (const ids of [live, seen]) ids.add(task?.task_id);
      }
    }
    if (!id) return;
    if (subtype === 'task_started') (message.ambient === true || message.skip_transcript === true ? hidden : seen).add(id);
    if (subtype === 'task_progress' && !hidden.has(id)) seen.add(id);
    if (subtype === 'task_notification') seen.delete(id);
  }
}

/** Unix seconds as an ISO time, or undefined for anything else. */
function secondsToIso(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 8.64e12) return undefined;
  return new Date(value * 1000).toISOString();
}

function parsed(line: string): Message | undefined {
  try {
    const message = JSON.parse(line) as unknown;
    return typeof message === 'object' && message !== null && !Array.isArray(message) ? (message as Message) : undefined;
  } catch {
    return undefined;
  }
}

/** Cuts a stream into lines. `handle` gets each one without its end. */
export class Lines {
  private parts: Buffer[] = [];
  private size = 0;
  constructor(
    private readonly handle: (line: string) => void | Promise<void>,
    private readonly limit = 64 * 1024 * 1024,
    private readonly who = 'Claude Code'
  ) {}

  async push(chunk: Uint8Array): Promise<void> {
    let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    for (;;) {
      const end = rest.indexOf(10);
      if (end < 0) break;
      await this.take(rest.subarray(0, end));
      rest = rest.subarray(end + 1);
    }
    if (rest.length === 0) return;
    this.size += rest.length;
    if (this.size > this.limit) throw new Error(`${this.who} wrote a line of more than ${this.limit} bytes`);
    this.parts.push(Buffer.from(rest));
  }

  /** Hands over what came after the last line end. */
  async end(): Promise<void> {
    if (this.parts.length > 0) await this.take(Buffer.alloc(0));
  }

  private async take(last: Buffer): Promise<void> {
    const line = Buffer.concat([...this.parts, last]).toString();
    this.parts = [];
    this.size = 0;
    if (line.trim() !== '') await this.handle(line);
  }
}

const COUNTS = { input: 'inputTokens', output: 'outputTokens', cacheRead: 'cacheReadInputTokens', cacheWrite: 'cacheCreationInputTokens' } as const;

/**
 * The tokens of one step, from its last `result` message. In a continued conversation that includes the earlier
 * steps, up to what the transcript said before. Leaves out a model with figures that are no counts.
 */
export function usageIn(result: unknown, before: unknown): Usage[] {
  const models = (from: unknown) => {
    const usage = (from as { modelUsage?: unknown } | undefined)?.modelUsage;
    return typeof usage === 'object' && usage !== null ? (usage as Record<string, Record<string, unknown> | null>) : {};
  };
  const earlier = models(before);
  return Object.entries(models(result)).flatMap(([model, now]) => {
    const usage: Usage = { model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    if (model === '' || model.length > 200) return [];
    for (const [name, field] of Object.entries(COUNTS) as [keyof typeof COUNTS, string][]) {
      const [count, base] = [now?.[field] ?? 0, (Object.hasOwn(earlier, model) && earlier[model]?.[field]) || 0];
      if (!isCount(count)) return [];
      usage[name] = Math.max(0, count - (isCount(base) ? base : 0));
    }
    return usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0 ? [usage] : [];
  });
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
