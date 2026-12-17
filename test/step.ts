// Talks to the program in the place of Claude Code, as Archon's SDK does.
import { spawn } from 'node:child_process';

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
  const child = spawn(program, args, { cwd, env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let [stdout, stderr] = ['', ''];
  const waiting: (() => void)[] = [];
  child.stdout.on('data', data => {
    stdout += data;
    for (const look of waiting) look();
  });
  child.stderr.on('data', data => void (stderr += data));
  child.stdin.on('error', () => {});
  const messages = () => stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Message);
  let code: number | null = null;
  child.once('exit', its => void (code = its));
  // The end of the output, as Archon waits for it. Not the end of the program.
  const done = new Promise<Step>(resolve => child.once('close', () => resolve({ code, messages: messages(), stdout, stderr })));
  return {
    child, done,
    send: (message: Message) => void child.stdin.write(`${JSON.stringify(message)}\n`),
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
