// A factory with the poller, the engine on the stand-ins, triage and a dispatcher as `wozka watch` makes it: for
// the test files whose name starts with `dispatch-`. People as in triage-at.ts.
import { existsSync } from 'node:fs';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import type { Ref } from '../src/state/tickets.ts';
import { triageAt } from './triage-at.ts';

/** A dispatcher as `wozka watch` makes it, with an engine that leaves the signal to its owner. */
export async function dispatchAt(config = '', more: Parameters<typeof triageAt>[1] = {}) {
  const at = await triageAt(config, { raiseAgain: false, ...more });
  const out: string[] = [];
  const err: string[] = [];
  /** Whether the CI of the repo lets runs start: the answer of src/ci/gates.ts. */
  const ci = { allows: true };
  const dispatcherOf = (options = at.options, stopRuns = () => at.engine.stop(), cleanUp = () => at.engine.cleanUp()) =>
    new Dispatcher({ ciAllows: () => ci.allows, ...options, out: line => out.push(line), err: line => err.push(line), stopRuns, cleanUp });
  const dispatcher = dispatcherOf();
  /** A pass of the poller, then of the dispatcher, without waiting for its runs. */
  const start = async (by = dispatcher) => {
    await at.pass();
    await by.pass();
  };
  /** The same, and waits until what it started has ended. */
  const pass = async (by = dispatcher) => {
    await start(by);
    await by.settled();
  };
  /** The agent says which issue it triages, waits for `go`, and then asks or answers. */
  const holding = (answer = `printf q > ../answer/questions.md; echo '{"questions":"questions.md"}' > ../answer/answer.json`) =>
    at.agent(`n=$(sed -n 's/.*"number": \\([0-9]*\\).*/\\1/p' ../input/triage.json | head -1); touch "${at.mark('started')}-$n"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; ${answer}`);
  const started = (number: number) => existsSync(`${at.mark('started')}-${number}`);
  const workflows = (ref: Ref) =>
    at.store.transaction(db => db.query('SELECT workflow, state FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) ORDER BY id').all(ref.tracker, ref.key) as { workflow: string; state: string }[]);
  return { ...at, poll: at.pass, out, err, ci, dispatcher, dispatcherOf, start, pass, holding, started, workflows };
}
