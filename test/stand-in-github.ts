// A server on this machine in the place of github.com and api.github.com, for one repo. It imitates only the calls of the
// factory, and answers any other with an error that names it. `github-contract.ts` holds what it has in common with
// GitHub, and `bun run test:github` tries the same there.
//
// What it does not do: it shows no page. Whether GitHub loads an image, notifies somebody, runs a command or closes an issue
// for a text cannot be seen here. It knows no right but to read administration settings, unless a test answers a call itself with `intercept`.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { Git, initRepo } from '../src/git.ts';
import { tempDir } from './helpers.ts';

export const TOKEN = 'github_pat_made_up_for_tests';

export interface Posted {
  number: number;
  id: number;
  body: string;
}
export interface Pull {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
  state: 'open' | 'closed';
}

export interface StandInGitHub {
  /** The folder with the repo that git gets. Bare, with `main` as the default branch. */
  dir: string;
  git: Git;
  url: string;
  lfsUrl: string;
  /** In the place of https://api.github.com. */
  address: string;
  pulls: Pull[];
  comments: Posted[];
  /** The LFS files that were uploaded, by their SHA-256. */
  files: Map<string, Uint8Array<ArrayBuffer>>;
  /** Every request, like `POST /api/repos/acme/webshop/pulls`. */
  requests: string[];
  /** Answers this request in another way, until it is undefined again. Undefined as its result leaves the request alone. */
  intercept: ((request: Request, body: string) => Response | undefined | Promise<Response | undefined>) | undefined;
  stop(): Promise<void>;
}

export async function standInGitHub({ repo = 'github.com/acme/webshop', isPublic = false, isAdmin = false } = {}): Promise<StandInGitHub> {
  const name = repo.slice('github.com/'.length);
  const root = tempDir();
  const dir = join(root, 'repo.git');
  await initRepo(dir, { bare: true });
  const git = new Git(dir);
  await git.text(['config', 'http.receivepack', 'true']);
  const commitOf = async (ref: string) => (await git.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { accept: [0, 1] })).stdout.trim();

  const [pulls, comments, files, requests]: [Pull[], Posted[], StandInGitHub['files'], string[]] = [[], [], new Map(), []];
  let [number, id] = [100, 5000];
  const refusal = (status: number, message: string, more = {}) => Response.json({ message, ...more }, { status });
  const signedIn = (request: Request) => [`Bearer ${TOKEN}`, `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`].includes(request.headers.get('authorization') ?? '');
  const shown = (pull: Pull) => ({
    number: pull.number, html_url: `https://github.com/${name}/pull/${pull.number}`, state: pull.state, draft: pull.draft, title: pull.title, body: pull.body,
    head: { ref: pull.head, repo: { full_name: name } }, base: { ref: pull.base },
  });

  async function api(request: Request, path: string, query: URLSearchParams, text: string): Promise<Response> {
    const body = text === '' ? {} : (JSON.parse(text) as Record<string, any>);
    if (!signedIn(request)) return refusal(401, 'Bad credentials');
    const own = `/repos/${name}`;
    if (!path.startsWith(own)) return refusal(404, 'Not Found');
    const call = `${request.method} ${path.slice(own.length)}`;
    const comment = /^POST \/issues\/(\d+)\/comments$/.exec(call);
    if (call === 'GET ') return Response.json({ full_name: name, default_branch: (await git.text(['symbolic-ref', '--short', 'HEAD'])).trim() });
    if (call === 'GET /actions/permissions') return isAdmin ? Response.json({ enabled: true }) : refusal(403, 'Resource not accessible by personal access token');
    if (call === 'GET /pulls') {
      const [owner, head] = (query.get('head') ?? '').split(/:(.*)/);
      return Response.json(pulls.filter(pull => pull.state === query.get('state') && owner === name.split('/')[0] && pull.head === head && pull.base === query.get('base')).map(shown));
    }
    if (call === 'POST /pulls') {
      const invalid = (error: object) => refusal(422, 'Validation Failed', { errors: [{ resource: 'PullRequest', ...error }] });
      for (const field of ['head', 'base']) if ((await commitOf(`refs/heads/${body[field]}`)) === '') return invalid({ field, code: 'invalid' });
      if (pulls.some(pull => pull.state === 'open' && pull.head === body.head && pull.base === body.base)) return invalid({ code: 'custom', message: `A pull request already exists for ${name.split('/')[0]}:${body.head}.` });
      if ((await commitOf(`refs/heads/${body.head}`)) === (await commitOf(`refs/heads/${body.base}`))) return invalid({ code: 'custom', message: `No commits between ${body.base} and ${body.head}` });
      const pull: Pull = { number: ++number, title: body.title, body: body.body, head: body.head, base: body.base, draft: body.draft, state: 'open' };
      pulls.push(pull);
      return Response.json(shown(pull), { status: 201 });
    }
    if (comment !== null) {
      const posted = { number: Number(comment[1]), id: ++id, body: String(body.body) };
      comments.push(posted);
      return Response.json({ id: posted.id, body: posted.body }, { status: 201 });
    }
    throw new Error(`The stand-in for GitHub has no answer for ${call}`);
  }

  async function lfs(request: Request, path: string, text: string): Promise<Response> {
    if (path === '/objects/batch') {
      const { operation, objects } = JSON.parse(text) as { operation: string; objects: { oid: string; size: number }[] };
      if (!signedIn(request) && !(isPublic && operation === 'download')) return refusal(401, 'Credentials needed');
      const answer = objects.map(({ oid, size }) =>
        operation === 'download' && !files.has(oid) ? { oid, size, error: { code: 404, message: 'Object does not exist' } }
          // GitHub already has it.
          : operation === 'upload' && files.has(oid) ? { oid, size }
            : { oid, size, authenticated: true, actions: { [operation]: { href: `${store.url.origin}/${oid}` } } });
      return Response.json({ transfer: 'basic', objects: answer }, { headers: { 'content-type': 'application/vnd.git-lfs+json' } });
    }
    throw new Error(`The stand-in for GitHub has no answer for ${request.method} of LFS at ${path}`);
  }

  /** Git's own program for this, as a server starts it. */
  function overHttp(request: Request, path: string, query: string, body: Uint8Array): Promise<Response> {
    const write = path === '/git-receive-pack' || query.includes('git-receive-pack');
    if (!signedIn(request) && (write || !isPublic)) return Promise.resolve(new Response('', { status: 401, headers: { 'www-authenticate': 'Basic realm="GitHub"' } }));
    return new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/git', ['http-backend'], {
        env: {
          PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: `/repo.git${path}`, QUERY_STRING: query, REMOTE_USER: 'ana',
          REQUEST_METHOD: request.method, CONTENT_TYPE: request.headers.get('content-type') ?? '', CONTENT_LENGTH: String(body.length),
          HTTP_CONTENT_ENCODING: request.headers.get('content-encoding') ?? '', GIT_PROTOCOL: request.headers.get('git-protocol') ?? '',
        },
      });
      const out: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.once('error', reject);
      child.once('close', () => {
        const all = Buffer.concat(out);
        const end = all.indexOf('\r\n\r\n');
        const headers = all.subarray(0, end).toString().split('\r\n').map(line => line.split(/: (.*)/) as [string, string]);
        const status = Number(headers.find(([name]) => name === 'Status')?.[1].slice(0, 3) ?? 200);
        resolve(new Response(new Uint8Array(all.subarray(end + 4)), { status, headers: headers.filter(([name]) => name !== 'Status').map(([name, value]): [string, string] => [name, value]) }));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(body);
    });
  }

  // GitHub keeps the content of LFS files on another server. That one gets no token.
  const store = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      requests.push(`${request.method} store${request.headers.has('authorization') ? ' with a token' : ''}`);
      if (request.method === 'PUT') {
        files.set(pathname.slice(1), new Uint8Array(await request.arrayBuffer()));
        return new Response();
      }
      const file = files.get(pathname.slice(1));
      return file === undefined ? new Response('', { status: 404 }) : new Response(file);
    },
  });
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 60,
    async fetch(request) {
      const { pathname, searchParams, search } = new URL(request.url);
      requests.push(`${request.method} ${pathname}`);
      const body = new Uint8Array(await request.arrayBuffer());
      const text = pathname.endsWith('-pack') ? '' : new TextDecoder().decode(body);
      const other = await made.intercept?.(request, text);
      if (other !== undefined) return other;
      try {
        if (pathname.startsWith('/api/')) return await api(request, pathname.slice('/api'.length), searchParams, text);
        const own = `/${name}.git`;
        if (pathname.startsWith(`${own}/info/lfs`)) return await lfs(request, pathname.slice(`${own}/info/lfs`.length), text);
        if (pathname.startsWith(`${own}/`)) return await overHttp(request, pathname.slice(own.length), search.slice(1), body);
        throw new Error(`The stand-in for GitHub has no answer for ${request.method} ${pathname}`);
      } catch (error) {
        return refusal(500, (error as Error).message);
      }
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const made: StandInGitHub = {
    dir, git, url: `${origin}/${name}.git`, lfsUrl: `${origin}/${name}.git/info/lfs`, address: `${origin}/api`, pulls, comments, files, requests, intercept: undefined,
    stop: async () => {
      await Promise.all([server.stop(true), store.stop(true)]);
    },
  };
  return made;
}
