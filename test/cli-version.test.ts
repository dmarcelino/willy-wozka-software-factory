import { describe, expect, test } from 'bun:test';
import { runCli } from '../src/cli.ts';
import type { Manifest } from '../src/manifest.ts';
import { exampleManifest, tempDir, writeProgram } from './helpers.ts';

async function wozka(args: string[], path: string, manifest: Manifest | undefined = exampleManifest()) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    manifest,
    env: { PATH: path, HOME: path },
    out: line => out.push(line),
    err: line => err.push(line),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** A folder for PATH with a stand-in for sbx that prints `output`. */
function sbxPrinting(output: string, exit = 0): string {
  const dir = tempDir();
  writeProgram(`${dir}/sbx`, `#!/bin/sh\n[ "$*" = "version --json" ] || exit 9\n/bin/cat <<'END'\n${output}\nEND\nexit ${exit}\n`);
  return dir;
}

const client = (version: string) => JSON.stringify({ client: { version }, server: { state: 'running' } });

describe('wozka version', () => {
  test('shows the factory, Archon with its commit, and sbx', async () => {
    const { code, out } = await wozka(['version'], sbxPrinting(client('v0.56.0')));
    expect(code).toBe(0);
    expect(out).toContain('wozka 1.0.0');
    expect(out).toContain(`Archon 0.20.0-wozka.aaaaaaaaa (commit ${'a'.repeat(40)})`);
    expect(out).toContain('sbx 0.56.0 (tested with this release)');
  });

  test('--json carries the manifest and the sbx check', async () => {
    const { code, out } = await wozka(['version', '--json'], sbxPrinting(client('v0.56.0')));
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ manifest: exampleManifest(), sbx: { status: 'tested', installed: '0.56.0' } });
  });

  test('an untested sbx is named with the tested versions', async () => {
    const { code, out } = await wozka(['version'], sbxPrinting(client('v0.57.1')));
    expect(code).toBe(0);
    expect(out).toContain('sbx 0.57.1 (not tested with this release, tested: 0.56.0)');
  });

  test('sbx is missing', async () => {
    const { code, out } = await wozka(['version'], tempDir());
    expect(code).toBe(0);
    expect(out).toContain('sbx not installed (tested: 0.56.0)');
  });

  test('the version is read while the sbx service is not running', async () => {
    const answer = JSON.stringify({ client: { version: 'v0.56.0' }, server: { state: 'unavailable', error: 'connection refused' } });
    const { out } = await wozka(['version', '--json'], sbxPrinting(answer, 1));
    expect(JSON.parse(out).sbx).toEqual({ status: 'tested', installed: '0.56.0' });
  });

  test.each(['', 'sbx version v0.56.0', '{}', 'null', client('newest')])('output %p is not reported as tested', async output => {
    const { code, out } = await wozka(['version', '--json'], sbxPrinting(output));
    expect(code).toBe(0);
    expect(JSON.parse(out).sbx.status).toBe('unreadable');
  });

  test('says so when it runs from source', async () => {
    const out: string[] = [];
    const code = await runCli(['version'], { manifest: undefined, env: {}, out: l => out.push(l), err: () => {} });
    expect(code).toBe(0);
    expect(out[0]).toContain('from source');
  });
});

describe('wrong usage', () => {
  test.each([[['frobnicate'], 'Unknown command "frobnicate"'], [[], 'Usage'], [['version', '--nope'], '--nope']] as [string[], string][])(
    '%p exits with 2',
    async (args, message) => {
      const { code, out, err } = await wozka(args, tempDir());
      expect(code).toBe(2);
      expect(err).toContain(message);
      expect(out).toBe('');
    }
  );
});
