import type { ExecResult, Flow } from '../exec.ts';
import type { CodexSignIn } from '../agents.ts';
import type { Provider, Site } from './sites.ts';

/** How to make a sandbox. It can reach nothing until it is opened with a list of sites. */
export interface BoxSpec {
  name: string;
  /** The folder of the host it gets, at the same path inside. Programs in the sandbox can write to it. */
  folder: string;
  /** More folders, each at the same path inside. Nobody in the sandbox can write to them, also not with root. */
  readOnly?: readonly string[];
  /**
   * Files of the host that are each shown in the place of `.git` in the folder, or in the folder `path` within it, which
   * has to be reached through folders only. Nobody can write to one without root. But a program without root can move a
   * folder on the way to an inner one, and make another in its place.
   */
  gitFiles?: readonly { path: string; file: string }[];
}

export interface RunOptions {
  /** Variables for this program only. Their values are not in the arguments of a program on the host. */
  env?: Readonly<Record<string, string>>;
  /** The folder to start in. By default the one the sandbox was made with. */
  folder?: string;
  signal?: AbortSignal | undefined;
}

export interface FlowHandlers {
  onOutput: (chunk: Buffer) => void | Promise<void>;
  onError?: (chunk: Buffer) => void | Promise<void>;
}

/** A value that a sandbox can use in requests to one site, and cannot read. */
export interface SiteSecret {
  /** The variable that gets the placeholder. */
  name: string;
  host: string;
  value: string;
}

/** There is no image to make a sandbox from, and it could not be fetched. */
export class NoImage extends Error {}

/**
 * What the factory needs from whatever isolates agents. The rest of the factory knows only this, and
 * says nothing about sbx. Every call throws with a message for the developer when it fails.
 */
export interface SandboxDriver {
  /**
   * Throws when no sandbox can be used now: the program is missing, a default does not hold, or nobody is signed in to
   * Claude. With `codex`, also when nothing is stored for OpenAI. Which sign-in is stored cannot be told.
   */
  assertReady(codex?: CodexSignIn): Promise<void>;
  /** The names of all sandboxes on this machine, also those of others, and whether each one runs. */
  list(): Promise<{ name: string; running: boolean }[]>;
  /** Makes a sandbox that reaches nothing. Leaves none behind when it fails. Throws a `NoImage` when that is the reason. */
  make(spec: BoxSpec, signal?: AbortSignal): Promise<void>;
  /**
   * Lets it reach the sites on the list and no other, whatever was set before. While that is not
   * complete, it reaches nothing. It does not have to run. `provider` is that of the agent that will work in it, by default
   * Claude: its sites are on the list, and its sign-in is the only one that a program may use.
   */
  setSites(name: string, sites: readonly Site[], signal?: AbortSignal, provider?: Provider): Promise<void>;
  /** Starts it, and throws unless attempts from inside to leave the list are shown to be blocked, to the other agent's provider too. */
  assertClosed(name: string, sites: readonly Site[], signal?: AbortSignal, provider?: Provider): Promise<void>;
  /** Runs a program as the user agents have, and collects its output. */
  exec(name: string, command: readonly string[], options?: RunOptions & { timeoutMs?: number; input?: string | Uint8Array | ReadableStream<Uint8Array> }): Promise<ExecResult>;
  /** Runs a program whose input and output flow. Ending it on the host does not end it in the sandbox: only `stop` does. */
  flow(name: string, command: readonly string[], options: RunOptions & FlowHandlers): Flow;
  /** Runs a program in the developer's terminal. */
  terminal(name: string, command: readonly string[], options?: RunOptions): Promise<number | null>;
  /** Ends everything in it, and returns only when it is seen to be stopped. Not being there is fine. Keeps its files. */
  stop(name: string): Promise<void>;
  /** Removes it with what it holds and the secrets kept for it. Not being there is fine. */
  remove(name: string): Promise<void>;
  /** Makes a port of it reachable on the loopback address of this machine. Returns the port there. */
  publishPort(name: string, port: number): Promise<number>;
  closePorts(name: string): Promise<void>;
  /** Keeps a value outside the sandbox that is put into its requests to one site. Returns the placeholder a program uses. */
  keepSecret(name: string, secret: SiteSecret): Promise<string>;
}
