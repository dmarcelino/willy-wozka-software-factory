/** Runs a program in a terminal of its own, as a developer does. */
export function inTerminal(command: readonly string[], cwd: string, env: Record<string, string>) {
  let text = '';
  const decoder = new TextDecoder();
  const child = Bun.spawn([...command], {
    cwd, env, terminal: { cols: 200, rows: 50, data: (_, data) => void (text += decoder.decode(data, { stream: true })) },
  });
  const ended = child.exited.then(async code => {
    // What it said last can come after its end.
    await Bun.sleep(100);
    return { code, text };
  });
  return {
    child, ended,
    text: () => text,
    type: (line: string) => void child.terminal!.write(`${line}\r`),
    /** Waits until the terminal shows this, and throws when the program ends before that. */
    until: async (wanted: string | RegExp) => {
      for (;;) {
        const found = typeof wanted === 'string' ? text.includes(wanted) : wanted.test(text);
        if (found) return;
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`It ended before it showed ${wanted}:\n${(await ended).text}`);
        await Bun.sleep(50);
      }
    },
  };
}
