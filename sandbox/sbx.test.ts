// Holds the real sbx against what the stand-in and the factory take for granted: docs/testing.md.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { runSbx } from '../src/check-sandbox.ts';
import { sbxContract } from '../test/sbx-contract.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(180_000);

const program = await readySbx();
/** The developer's own sandboxes. Not all fields, because some change by themselves. */
const others = async () =>
  (JSON.parse((await runSbx(program, ['ls', '--json'])).stdout) as Record<string, unknown>[]).map(({ id, name, status }) => ({ id, name, status }));
const before = await others();

sbxContract(program);

test('the sandboxes that were there before are the same, and no other is left', async () => {
  expect(await others()).toEqual(before);
});
