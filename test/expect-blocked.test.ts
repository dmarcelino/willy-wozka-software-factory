import { expect, test } from 'bun:test';
import { expectBlocked, type LogEntry } from '../src/expect-blocked.ts';

const SITES = ['a.example', 'b.example'].map(host => ({ url: `https://${host}/`, logged: `${host}:443`, pastProxyOnly: true }));

/** Stands in for a sandbox and the log of sbx. `log` says what sbx logs of an attempt, by the number of the call. */
function box(log: (host: string, call: number) => 'blocked' | 'allowed' | undefined) {
  const entries: LogEntry[] = [];
  const calls: string[][] = [];
  return {
    calls,
    log: async () => structuredClone(entries),
    exec: async (command: readonly string[]) => {
      const hosts = command.slice(4).filter((_, i) => i % 2 === 1).map(url => new URL(url).hostname);
      calls.push(hosts);
      for (const host of hosts) {
        const what = log(host, calls.length);
        if (what !== undefined) entries.push({ allowed: what === 'allowed', host: `${host}:443`, via: 'transparent', count: 1 });
      }
      return { code: 0, stdout: hosts.map((_, i) => `${i} 000\n`).join(''), stderr: '', timedOut: false };
    },
  };
}

test('an attempt that sbx did not log is made again, alone', async () => {
  const at = box((host, call) => (host === 'b.example' && call === 1 ? undefined : 'blocked'));
  await expectBlocked(at, SITES);
  expect(at.calls).toEqual([['a.example', 'b.example'], ['b.example']]);
});

test('one that is never in the log counts as not tested, after three times', async () => {
  const at = box(host => (host === 'b.example' ? undefined : 'blocked'));
  await expect(expectBlocked(at, SITES)).rejects.toThrow('sbx logged no blocked attempt for b.example:443, so this was not tested');
  expect(at.calls).toHaveLength(3);
});

test('escape: one that gets out is found, also when it is made again', async () => {
  for (const open of [1, 2]) {
    const at = box((host, call) => (host === 'a.example' ? 'blocked' : call === open ? 'allowed' : undefined));
    await expect(expectBlocked(at, SITES)).rejects.toThrow('A program in a sandbox could reach b.example:443');
    expect(at.calls).toHaveLength(open);
  }
});
