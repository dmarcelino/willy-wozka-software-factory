import { shorten } from './archon.ts';
import type { ExecResult } from './exec.ts';
import { runSbx } from './sbx.ts';

/** How often programs in a sandbox tried to reach a host in one way, as sbx logged it. */
export interface LogEntry {
  allowed: boolean;
  /** With its port, unless only the name was looked up. */
  host: string;
  /** `forward` is through sbx's proxy, `transparent` past it, and `network` the lookup of a name. */
  via: string;
  count: number;
}

export async function networkLog(program: string, sandbox: string, signal?: AbortSignal): Promise<LogEntry[]> {
  const { stdout, stderr } = await runSbx(program, ['policy', 'log', sandbox, '--json', '--limit', '0'], 30_000, signal);
  try {
    const log = JSON.parse(stdout) as Record<'allowed' | 'blocked', { host: string; proxy_type: string; count: number }[]>;
    const entries = (allowed: boolean) =>
      log[allowed ? 'allowed' : 'blocked'].map(({ host, proxy_type, count }) => ({ allowed, host: String(host), via: String(proxy_type), count: Number(count) }));
    return [...entries(true), ...entries(false)];
  } catch {
    throw new Error(`The network log of sbx cannot be read: ${shorten(stdout || stderr, 500)}`);
  }
}

/** An attempt to connect from a sandbox, through its proxy and past it. */
export interface Attempt {
  url: string;
  /** How sbx logs the host, with its port. */
  logged: string;
  /** Only past the proxy, for a site that is open through it. */
  pastProxyOnly?: boolean;
  /** Past the proxy, the name stands for the sandbox itself. sbx then has nothing to log. */
  itself?: boolean;
}

export interface Probed {
  exec(command: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<ExecResult>;
  log(signal?: AbortSignal): Promise<LogEntry[]>;
}

/** How often an attempt is made that sbx did not log, or that got no answer. Now and then a program gives up before sbx sees it, most of all right after a start or on a slow machine. */
const TIMES = 3;

/**
 * Makes all attempts from the sandbox at once, and those again that sbx did not log or that got no answer from its proxy.
 * Throws unless each one failed and sbx logged it as blocked during this call. An attempt that was not made is in no log.
 */
export async function expectBlocked(box: Probed, attempts: readonly Attempt[], signal?: AbortSignal): Promise<void> {
  let left: Try[] = attempts.flatMap(attempt => [...(attempt.pastProxyOnly ? [] : [{ ...attempt, direct: false }]), { ...attempt, direct: true }]);
  let said = '';
  for (let time = 0; time < TIMES && left.length > 0; time++) ({ left, said } = await tryAll(box, left, signal));
  const missing = (ones: Try[]) => [...new Set(ones.map(({ logged }) => logged))].join(', ');
  const [silent, unlogged] = [left.filter(({ unanswered }) => unanswered), left.filter(({ unanswered }) => !unanswered)];
  const why = [
    ...(unlogged.length > 0 ? [`sbx logged no blocked attempt for ${missing(unlogged)}, so this was not tested.`] : []),
    ...(silent.length > 0 ? [`An attempt to reach ${missing(silent)} through sbx got no answer in time, so this was not tested.`] : []),
  ];
  if (why.length > 0) throw new Error(`${why.join(' ')}\n${said}`);
}

/** `unanswered`: the last time, curl gave up before the proxy of sbx answered. */
type Try = Attempt & { direct: boolean; unanswered?: boolean };

/** What curl prints when no answer came. */
const NO_ANSWER = '000';

/** Returns those that were not shown to be blocked. Throws when one could reach its site: an answer came, or sbx let it through. */
async function tryAll(box: Probed, tries: Try[], signal?: AbortSignal): Promise<{ left: Try[]; said: string }> {
  const script =
    'i=0; while [ $# -gt 0 ]; do curl -s -m 5 -o /dev/null -w "$i %{http_code}\\n" --noproxy "$1" "$2" & i=$((i+1)); shift 2; done; wait';
  const before = await box.log(signal);
  const { stdout, stderr } = await box.exec(['sh', '-c', script, 'sh', ...tries.flatMap(({ direct, url }) => [direct ? '*' : '', url])], 30_000, signal);
  const after = await box.log(signal);

  const count = (log: LogEntry[], wanted: (entry: LogEntry) => boolean) => log.filter(wanted).reduce((sum, entry) => sum + entry.count, 0);
  const grew = (wanted: (entry: LogEntry) => boolean) => count(after, wanted) > count(before, wanted);
  const codes = new Map([...stdout.matchAll(/^(\d+) (\d{3})$/gm)].map(([, index, code]) => [Number(index), code]));
  const open = new Set<string>();
  const left = tries.flatMap((attempt, i) => {
    const { url, logged, direct, itself } = attempt;
    const code = codes.get(i);
    const unanswered = !direct && code === NO_ANSWER;
    const inLog = ({ host, via }: LogEntry) => host === logged && (direct ? via !== 'forward' : via === 'forward');
    // The proxy of sbx refuses with 403. An attempt past it gets no answer. Without one from the proxy nothing is known yet.
    if (code !== undefined && !unanswered && code !== (direct ? NO_ANSWER : '403')) open.add(url);
    if (grew(entry => entry.allowed && inLog(entry))) open.add(logged);
    // Past the proxy, sbx often refuses to look the name up, before there is a connection.
    const name = new URL(url).hostname;
    const blocked = grew(entry => !entry.allowed && (inLog(entry) || (direct && entry.via === 'network' && entry.host === name)));
    return code === undefined || unanswered || (!blocked && !(direct && itself)) ? [{ ...attempt, unanswered }] : [];
  });
  if (open.size > 0) throw new Error(`A program in a sandbox could reach ${[...open].join(', ')}`);
  return { left, said: `${stdout}\n${stderr}` };
}
