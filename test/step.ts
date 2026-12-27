// Talks to the program in the place of Claude Code, as Archon's SDK does.

/** What Archon's SDK passes, as it was seen. */
export const TALK = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-mode=bypassPermissions', '--allow-dangerously-skip-permissions'];

export type Message = Record<string, any>;
export interface Step {
  code: number | null;
  messages: Message[];
  stdout: string;
  stderr: string;
}

/** Starts `command` the way Archon's SDK starts Claude Code. `env` comes on top of the little a program needs. */
export function launchStep([program = '', ...args]: readonly string[], cwd: string, env: Record<string, string> = {}) {
  const child = Bun.spawn([program, ...args], { cwd, env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let [stdout, stderr] = ['', ''];
  const waiting: (() => void)[] = [];
  const read = async (from: ReadableStream<Uint8Array>, add: (text: string) => void) => {
    for await (const chunk of from) add(Buffer.from(chunk).toString());
  };
  const outputs = [
    read(child.stdout, text => {
      stdout += text;
      for (const look of waiting) look();
    }),
    read(child.stderr, text => void (stderr += text)),
  ];
  const messages = () => stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Message);
  // The end of the output, as Archon waits for it. Not the end of the program.
  const done = Promise.all([child.exited, ...outputs]).then((): Step => ({ code: child.signalCode === null ? child.exitCode : null, messages: messages(), stdout, stderr }));
  return {
    child, done,
    send: (message: Message) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      // It may have ended before it read this.
      void Promise.try(() => child.stdin.flush()).catch(() => {});
    },
    until: (wanted: (message: Message) => boolean) =>
      new Promise<Message>((resolve, reject) => {
        const look = () => {
          const found = messages().find(wanted);
          if (found !== undefined) resolve(found);
        };
        waiting.push(look);
        look();
        void done.then(step => reject(new Error(`It ended before that: ${step.stderr}\n${step.stdout}`)));
      }),
  };
}
export const prompt = (text: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null });
export const isIdle = (message: Message) => message.subtype === 'session_state_changed';

/** Claude Code has answered, and waits for more. Archon does not hear of the second, see `Talk.idle`. */
export const isResult = (message: Message) => message.type === 'result';
