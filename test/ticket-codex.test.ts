// Codex in the sandbox of a ticket (spec sandbox-toolchain, "Codex only where a workflow uses it" and "Codex in the version of the
// release"). A file beside test/ticket-sandbox.test.ts, so that neither takes too long. The real Codex: sandbox/codex.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../pins.json';
import { findPlace, openTriage, useSandbox } from '../src/sandbox/ticket-sandbox.ts';
import { tempDir } from './helpers.ts';
import { exampleTools, openSites, OTHER, REPO, TICKET, ticketFactory, type TicketFactory, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const place = (at: TicketFactory) => findPlace(at.options, at.folder())!;

describe('Codex', () => {
  const PROGRAM = '.wozka/codex/bin/codex';
  const has = (at: TicketFactory) => existsSync(join(at.sbx.homeOf(at.name()), PROGRAM));

  test('comes with the first run that has a step for it, in a new sandbox around the same worktree, and stays for the later ones', async () => {
    const at = await ticketFactory();
    await at.open();
    const name = at.name();
    expect([at.record()!.codex, has(at)]).toEqual([false, false]);
    writeFileSync(join(at.folder(), 'work.ts'), 'work');

    await at.open(TICKET, { codex: true });
    const withCodex = at.name();
    expect(withCodex).not.toBe(name);
    expect(await at.sbx.sandboxes()).toEqual([withCodex]);
    expect([at.record()!.codex, has(at)]).toEqual([true, true]);
    expect(readFileSync(join(at.folder(), 'work.ts'), 'utf8')).toBe('work');
    expect(await openSites(at)).toEqual(['api.anthropic.com']);

    await at.open();
    await useSandbox(at.options, place(at), async () => {});
    expect([at.name(), at.record()!.codex]).toEqual([withCodex, true]);
  });

  test('is in no other sandbox: another ticket, a triage', async () => {
    const at = await ticketFactory();
    await at.open(TICKET, { codex: true });
    await at.open(OTHER);
    await openTriage(at.options, TICKET, { repo: REPO });
    expect([at.record(OTHER)!.codex, at.record(TICKET, 'triage')!.codex]).toEqual([false, false]);
    expect(at.sbx.calls().filter(call => call.includes(pins.codex.sha512.arm64))).toHaveLength(1);
  });

  test("another version in the release gives a new sandbox where it is, and changes no other", async () => {
    const at = await ticketFactory();
    await at.open(TICKET, { codex: true });
    await at.open(OTHER);
    const [name, other, tools] = [at.name(), at.name(OTHER), at.record(OTHER)!.tools];
    const pinned = pins.codex.version;
    pins.codex.version = '99.0.1';
    try {
      await at.open(TICKET, { codex: true });
      await at.open(OTHER);
    } finally {
      pins.codex.version = pinned;
    }
    expect(at.name()).not.toBe(name);
    expect([at.name(OTHER), at.record(OTHER)!.tools]).toEqual([other, tools]);
  });

  /** What the registry has for Codex: a package with a program that says its version, and the SHA-512 of it. */
  const registry = async () => {
    const dir = tempDir();
    writeFiles(join(dir, 'package', 'vendor', 'example-linux', 'bin'), { codex: '#!/bin/sh\necho codex-cli 1.2.3\n' });
    chmodSync(join(dir, 'package', 'vendor', 'example-linux', 'bin', 'codex'), 0o755);
    const archive = join(dir, 'codex.tgz');
    expect(Bun.spawnSync(['/usr/bin/tar', '-czf', archive, '-C', dir, 'package']).exitCode).toBe(0);
    const sha512 = new Bun.CryptoHasher('sha512').update(readFileSync(archive)).digest('base64');
    const web = Object.fromEntries(['arm64', 'x64'].map(arch => [`https://registry.npmjs.org/@openai/codex/-/codex-1.2.3-linux-${arch}.tgz`, archive]));
    // With what installs the OpenSpec CLI, which every sandbox for work gets.
    const tools = await exampleTools();
    return { mise: tools.mise, web: { ...tools.web, ...web }, codex: { version: '1.2.3', sha512: { arm64: sha512, x64: sha512 } } };
  };

  test('is unpacked from the package that the release names, and the registry is closed again', async () => {
    const { web, codex, mise } = await registry();
    const at = await ticketFactory({ sbx: { web } });
    Object.assign(at.options, { codex, mise });
    await at.open(TICKET, { codex: true });
    expect((await at.inside(['sh', '-c', `"$HOME/${PROGRAM}" --version`])).stdout).toBe('codex-cli 1.2.3\n');
    expect(readdirSync(join(at.sbx.homeOf(at.name()), '.wozka')).filter(name => name.includes('codex'))).toEqual(['codex']);
    expect(await openSites(at)).toEqual(['api.anthropic.com']);
  });

  test('that could not be installed is not wanted by a later run without it', async () => {
    const { web, codex, mise } = await registry();
    const at = await ticketFactory({ sbx: { web } });
    Object.assign(at.options, { codex: { ...codex, sha512: { arm64: 'another', x64: 'another' } }, mise });
    await expect(at.open(TICKET, { codex: true })).rejects.toThrow('could not be installed');
    await at.open();
    expect(at.record()).toMatchObject({ state: 'ready', codex: false });
    // Control: a run with a step for it wants it again.
    await expect(at.open(TICKET, { codex: true })).rejects.toThrow('could not be installed');
  });

  test('escape: another file than that: no agent runs, the sandbox is removed, and both checksums are named', async () => {
    const { web, codex, mise } = await registry();
    const at = await ticketFactory({ sbx: { web } });
    const wrong = 'A'.repeat(86) + '==';
    Object.assign(at.options, { codex: { version: codex.version, sha512: { arm64: wrong, x64: wrong } }, mise });
    const refused = at.open(TICKET, { codex: true });
    await expect(refused).rejects.toThrow('Codex 1.2.3');
    await refused.catch((error: Error) => {
      expect(error.message).toContain(codex.sha512.arm64);
      expect(error.message).toContain(wrong);
    });
    expect(await at.sbx.sandboxes()).toEqual([]);
  });

  test('while it works, the sandbox reaches its provider in the place of Claude, tested before it starts', async () => {
    const at = await ticketFactory({ sbx: { openai: 'key' } });
    await at.open(TICKET, { codex: true });
    for (const [codex, site] of [['api-key', 'api.openai.com'], ['chatgpt', 'chatgpt.com'], [undefined, 'api.anthropic.com']] as const) {
      const before = at.sbx.calls().length;
      await useSandbox(at.options, place(at), async () => {
        expect(await openSites(at)).toEqual([site]);
        const calls = at.sbx.calls().slice(before);
        const [changed, tested] = [calls.findLastIndex(call => /^policy (allow|deny|rm)/.test(call)), calls.findIndex(call => call.startsWith('exec') && call.includes('curl'))];
        expect(changed).toBeGreaterThan(-1);
        expect(tested).toBeGreaterThan(changed);
      }, { codex });
    }
  });
});
