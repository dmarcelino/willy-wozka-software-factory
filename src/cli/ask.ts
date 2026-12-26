import { createInterface } from 'node:readline';

// A question to the developer in their terminal, and how what they are asked about is shown: `wozka approve`,
// `wozka config`, `wozka credential` and `wozka requests`. No option and no input from a program answers it. It is a hurdle and no proof of a
// person: a program that runs as the developer can imitate a terminal.

/** Whether somebody can be asked: both what is typed and what is shown are a terminal. */
export const atTerminal = (): boolean => process.stdin.isTTY === true && process.stdout.isTTY === true;

/** Asks, and returns whether the answer was exactly `yes`. */
export const saysYes = async (question: string): Promise<boolean> => (await answerTo(`\n${question} Type yes, or anything else to leave it: `)) === 'yes';

/** What the developer types. Undefined when they end the command or the terminal is gone. */
async function answerTo(question: string): Promise<string | undefined> {
  if (!(await silence())) return undefined;
  return await new Promise(resolve => {
    const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    lines.once('SIGINT', () => lines.close());
    lines.once('close', () => resolve(undefined));
    lines.question(question, answer => {
      resolve(answer.trim());
      lines.close();
    });
  });
}

/** How long nothing has to come before it counts as the end of what was pasted. */
const QUIET_MS = 200;

/**
 * Asks for something that the terminal does not show, such as a token, and returns it as typed. Undefined when the developer ends the command or
 * the terminal is gone. Throws for more than one line: the rest of a pasted text would go to the shell as commands.
 */
export async function hiddenAnswer(question: string): Promise<string | undefined> {
  if (!(await silence())) return undefined;
  const { stdin, stdout } = process;
  const decoder = new TextDecoder();
  return await new Promise((resolve, reject) => {
    let typed: string[] = [];
    let more = false;
    /** Set once Enter was pressed. */
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const done = (end: () => void) => {
      clearTimeout(quiet);
      stdin.off('data', onData).off('end', onEnd).off('error', onEnd);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      end();
    };
    const onEnd = () => done(() => resolve(undefined));
    const onEnter = () => {
      if (more) return done(() => reject(new Error('That was more than one line, and a credential is one line. Nothing was stored')));
      const answer = typed.join('');
      if (/[\x00-\x08\x0b-\x1f\x7f]/.test(answer)) return done(() => reject(new Error('That held a key that is no character, such as an arrow. Nothing was stored')));
      done(() => resolve(answer));
    };
    const onData = (data: Buffer) => {
      for (const character of decoder.decode(data, { stream: true })) {
        // Ctrl-C and Ctrl-D are no signals while single keys are read.
        if (character === '\u0003' || character === '\u0004') return onEnd();
        if (character === '\r' || character === '\n') quiet ??= setTimeout(onEnter, QUIET_MS);
        else if (quiet !== undefined) more = true;
        else if (character === '\u007f' || character === '\b') typed.pop();
        // Ctrl-U
        else if (character === '\u0015') typed = [];
        else typed.push(character);
      }
      quiet?.refresh();
    };
    // Before the question is there, so that nothing is shown that is typed at once.
    stdin.setRawMode(true);
    stdin.on('data', onData).on('end', onEnd).on('error', onEnd);
    stdin.resume();
    stdout.write(question);
  });
}

/**
 * Throws away what was typed before the question, because that was no answer to it. Waits until nothing has come for a
 * moment. Returns false when the developer ends the command or the terminal is gone.
 */
function silence(): Promise<boolean> {
  const { stdin } = process;
  return new Promise(resolve => {
    const done = (goOn: boolean) => {
      clearTimeout(timer);
      stdin.off('data', onData).off('end', onEnd).off('error', onEnd);
      stdin.setRawMode(false);
      resolve(goOn);
    };
    const onEnd = () => done(false);
    // Ctrl-C and Ctrl-D are no signals while single keys are read.
    const onData = (data: Buffer) => (/[\u0003\u0004]/.test(data.toString()) ? done(false) : timer.refresh());
    const timer = setTimeout(() => done(true), QUIET_MS);
    // As single keys, because the terminal otherwise keeps back a line that has not ended.
    stdin.setRawMode(true);
    stdin.on('data', onData).on('end', onEnd).on('error', onEnd);
  });
}

/**
 * Puts something in front of a line, and again wherever the terminal would break it. Otherwise text from a repo
 * could be as long as it takes to look like a line of the factory.
 */
export function margin(front: string, line: string, columns: number): string[] {
  const room = Math.max(20, columns - Bun.stringWidth(front) - 1);
  const parts: string[] = [];
  let [part, width] = ['', 0];
  for (const character of line.replaceAll('\t', '    ')) {
    const its = Bun.stringWidth(character);
    if (width + its > room) {
      parts.push(part);
      [part, width] = ['', 0];
    }
    part += character;
    width += its;
  }
  return [...parts, part].map(part => `${front}${part}`);
}
