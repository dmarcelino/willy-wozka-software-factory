import { findSbx } from '../src/sbx.ts';
import { sbxProblem } from '../src/check-sandbox.ts';

/** The full path of the real sbx. Throws when it is not ready, so that a suite that cannot run never passes. */
export async function readySbx(): Promise<string> {
  const program = findSbx(process.env.PATH);
  const problem = await sbxProblem(program);
  if (program === undefined || problem !== undefined) throw new Error(`The sandbox suite cannot run. ${problem}`);
  return program;
}
