// A client of `wozka mcp`: it starts the server as Claude Code does and speaks the current revision to it.
import { join } from 'node:path';
import { CURRENT } from '../src/mcp/protocol.ts';

export interface Answer {
  /** What the tool gave. Undefined when it failed. */
  value: Record<string, any> | undefined;
  /** Why it failed, as the session reads it. */
  error: string | undefined;
}

export function mcpClient(env: Record<string, string>, { command = [process.execPath, '--no-env-file', join(import.meta.dir, 'mcp-main.ts'), 'mcp'], cwd = '/', name = 'claude-code' }: { command?: string[]; cwd?: string; name?: string } = {}) {
  const child = Bun.spawn(command, { cwd, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  const waiting = new Map<number, (message: any) => void>();
  let [raw, last] = ['', 0];
  const _meta = { 'io.modelcontextprotocol/protocolVersion': CURRENT, 'io.modelcontextprotocol/clientInfo': { name, version: '1.0.0' }, 'io.modelcontextprotocol/clientCapabilities': {} };
  const reading = (async () => {
    let rest = '';
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      const text = decoder.decode(chunk, { stream: true });
      raw += text;
      const lines = (rest + text).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        const message = JSON.parse(line);
        waiting.get(message.id)?.(message);
      }
    }
    for (const done of waiting.values()) done({ error: { message: 'The server ended' } });
  })();
  const send = (message: object) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    void child.stdin.flush();
  };
  const begin = (method: string, params: object = {}) => {
    const id = ++last;
    const answer = new Promise<any>(done => waiting.set(id, done)).finally(() => waiting.delete(id));
    send({ id, method, params: { ...params, _meta } });
    return { id, answer };
  };
  const call = async (tool: string, args: object = {}): Promise<Answer> => {
    const { result, error } = await begin('tools/call', { name: tool, arguments: args }).answer;
    if (error !== undefined) throw new Error(error.message);
    return result.isError ? { value: undefined, error: result.content[0].text } : { value: result.structuredContent, error: undefined };
  };
  return {
    child, begin, call,
    request: async (method: string) => (await begin(method).answer).result,
    cancel: (id: number) => send({ method: 'notifications/cancelled', params: { requestId: id, _meta } }),
    /** Everything the server wrote so far. */
    raw: () => raw,
    /** The client goes away: it closes the server's input. Returns the server's code. */
    close: async () => {
      await child.stdin.end();
      const code = await child.exited;
      await reading;
      return code;
    },
  };
}
export type McpClient = ReturnType<typeof mcpClient>;
