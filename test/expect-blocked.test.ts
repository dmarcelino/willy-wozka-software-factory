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

/** The same through the proxy of sbx and past it. `code` is what curl shows of an attempt through the proxy. */
function proxied(answer: (call: number) => { code: string; logged?: 'blocked' | 'allowed' }) {
  const entries: LogEntry[] = [];
  const calls: string[][] = [];
  return {
    calls,
    log: async () => structuredClone(entries),
    exec: async (command: readonly string[]) => {
      const tries = command.slice(4);
      const lines: string[] = [];
      calls.push([]);
      for (let i = 0; i < tries.length; i += 2) {
        const host = `${new URL(tries[i + 1]!).hostname}:443`;
        const direct = tries[i] === '*';
        calls.at(-1)!.push(direct ? 'past' : 'through');
        const { code, logged } = direct ? { code: '000', logged: 'blocked' as const } : answer(calls.length);
        if (logged !== undefined) entries.push({ allowed: logged === 'allowed', host, via: direct ? 'transparent' : 'forward', count: 1 });
        lines.push(`${i / 2} ${code}\n`);
      }
      return { code: 0, stdout: lines.join(''), stderr: '', timedOut: false };
    },
  };
}
const SITE = [{ url: 'https://a.example/', logged: 'a.example:443' }];

test('no answer in time: made again, alone, and blocked once the refusal is there', async () => {
  const at = proxied(call => (call < 3 ? { code: '000', logged: 'blocked' } : { code: '403', logged: 'blocked' }));
  await expectBlocked(at, SITE);
  expect(at.calls).toEqual([['through', 'past'], ['through'], ['through']]);
});

test('no answer three times: not tested, and it says which site and that no answer came', async () => {
  for (const logged of ['blocked', undefined] as const) {
    const at = proxied(() => ({ code: '000', ...(logged && { logged }) }));
    await expect(expectBlocked(at, SITE)).rejects.toThrow('An attempt to reach a.example:443 through sbx got no answer in time, so this was not tested.');
    expect(at.calls).toHaveLength(3);
  }
});

test('escape: allowed, but slow: without an answer it is still found by the log; control: the same without an answer and blocked is made again', async () => {
  const slow = proxied(() => ({ code: '000', logged: 'allowed' }));
  await expect(expectBlocked(slow, SITE)).rejects.toThrow('A program in a sandbox could reach a.example:443');
  expect(slow.calls).toHaveLength(1);
  const blocked = proxied(call => ({ code: call === 1 ? '000' : '403', logged: 'blocked' }));
  await expectBlocked(blocked, SITE);
  expect(blocked.calls).toHaveLength(2);
});

test('escape: any answer but a refusal counts as open', async () => {
  for (const code of ['200', '301', '407', '502']) await expect(expectBlocked(proxied(() => ({ code, logged: 'blocked' })), SITE)).rejects.toThrow('could reach https://a.example/');
});
