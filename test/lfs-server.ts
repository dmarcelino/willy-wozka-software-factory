// A small Git LFS server on this machine, in the place of GitHub's. Keeps the files in memory.
import { describe } from 'bun:test';
import { findGitLfs, type Lfs } from '../src/git.ts';

const program = findGitLfs(process.env.PATH);

/** For tests that need the real git-lfs. Without it they are reported as skipped, but fail in CI. */
export const describeLfs = program !== undefined || process.env.CI ? describe : describe.skip;

export interface LfsServer {
  lfs: Lfs;
  /** The requests so far, like `GET /file/<SHA-256>`. */
  requests: string[];
  files: Map<string, Uint8Array<ArrayBuffer>>;
  stop(): Promise<void>;
}

export function lfsServer(): LfsServer {
  if (program === undefined) throw new Error('This test needs git-lfs on the PATH');
  const requests: string[] = [];
  const files: LfsServer['files'] = new Map();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { origin, pathname } = new URL(request.url);
      requests.push(`${request.method} ${pathname}`);
      if (pathname === '/lfs/objects/batch') {
        const { operation, objects } = (await request.json()) as { operation: string; objects: { oid: string; size: number }[] };
        const answer = objects.map(({ oid, size }) =>
          operation === 'download' && !files.has(oid)
            ? { oid, size, error: { code: 404, message: 'This file is not on the example server' } }
            : { oid, size, authenticated: true, actions: { [operation]: { href: `${origin}/file/${oid}` } } }
        );
        return Response.json({ transfer: 'basic', objects: answer }, { headers: { 'content-type': 'application/vnd.git-lfs+json' } });
      }
      const oid = pathname.replace('/file/', '');
      if (request.method === 'PUT') {
        files.set(oid, new Uint8Array(await request.arrayBuffer()));
        return new Response();
      }
      const file = files.get(oid);
      return file === undefined ? new Response('', { status: 404 }) : new Response(file);
    },
  });
  return { lfs: { program, url: `http://127.0.0.1:${server.port}/lfs` }, requests, files, stop: () => server.stop(true) };
}
