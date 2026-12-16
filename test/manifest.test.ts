import { describe, expect, test } from 'bun:test';
import { parseManifest } from '../src/manifest.ts';
import { compareVersions } from '../src/version-number.ts';
import { exampleManifest } from './helpers.ts';

/** The example with the field at `path` replaced, or removed when the value is undefined. */
function withField(path: string, value: unknown): unknown {
  const copy = structuredClone(exampleManifest()) as unknown as Record<string, unknown>;
  const keys = path.split('.');
  const last = keys.pop()!;
  const parent = keys.reduce((at, key) => at[key] as Record<string, unknown>, copy);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return copy;
}

describe('manifest', () => {
  test('accepts a complete manifest, and fields it does not know', () => {
    expect(parseManifest({ ...exampleManifest(), later: true })).toEqual(exampleManifest());
  });

  const fields = ['factory', 'archon', 'archon.version', 'archon.commit', 'archon.package', 'archon.package.file', 'archon.package.sha256', 'sbxTested'];
  test.each(fields)('refuses a manifest without %s', field => {
    expect(() => parseManifest(withField(field, undefined))).toThrow(field);
  });

  test.each([
    ['factory', 'v1.0.0'],
    ['archon.version', 'latest'],
    ['archon.commit', '3ff489a92'],
    ['archon.package.file', '../archon.tar.gz'],
    ['archon.package.sha256', 'B'.repeat(64)],
    ['sbxTested', []],
    ['sbxTested', ['0.56']],
  ])('refuses %s = %p', (field, value) => {
    expect(() => parseManifest(withField(field, value))).toThrow(field);
  });

  test.each([[null], ['text'], [[]]])('refuses %p', value => {
    expect(() => parseManifest(value)).toThrow('manifest');
  });
});

test('versions are compared by number', () => {
  expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
  expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  expect(compareVersions('1.2.3', '2.0.0')).toBeLessThan(0);
  expect(() => compareVersions('1.2', '1.2.3')).toThrow('1.2');
});
