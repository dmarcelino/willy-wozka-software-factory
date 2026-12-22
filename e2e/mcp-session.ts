// A session of an AI tool, for the tests of `wozka mcp`: starts the server as a client does, and calls its tools.
type Json = Record<string, any>;

const META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'acme-client', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

export function session(command: readonly string[], { cwd, env }: { cwd: string; env: Record<string, string> }) {
  const child = Bun.spawn([...command], { cwd, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  const waiting = new Map<number, (message: Json) => void>();
  const stderr = new Response(child.stderr).text();
  /** Everything the server wrote: only messages. */
  const lines: string[] = [];
  const read = (async () => {
    let rest = '';
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      const parts = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = parts.pop()!;
      for (const line of parts) {
        lines.push(line);
        const message = JSON.parse(line) as Json;
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
      }
    }
  })();
  let last = 0;
  const ask = async (method: string, params: Json = {}): Promise<Json> => {
    const id = ++last;
    const answer = new Promise<Json>(resolve => waiting.set(id, resolve));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: META } })}\n`);
    child.stdin.flush();
    const gone = child.exited.then(async code => {
      throw new Error(`The server ended with code ${code} before it answered ${method}: ${await stderr}`);
    });
    const { result, error } = await Promise.race([answer, gone]);
    if (error !== undefined) throw new Error(`${method}: ${error.message}`);
    return result;
  };
  return {
    lines, ask,
    /** The answer of a tool, or its error as the model reads it. */
    call: async (name: string, args: Json = {}): Promise<Json> => {
      const { isError, content, structuredContent } = await ask('tools/call', { name, arguments: args });
      if (isError) throw new Error(content[0].text);
      return structuredContent;
    },
    /** Goes away, as a client does, and says how the server ended. */
    end: async () => {
      child.stdin.end();
      const code = await child.exited;
      await read;
      return { code, stderr: await stderr };
    },
  };
}
export type Session = ReturnType<typeof session>;
