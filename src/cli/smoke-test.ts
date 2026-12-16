import { realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { runSmokeTest } from '../smoke-test.ts';
import { command } from './command.ts';

/** An older factory calls this on the version it is about to install. Its form must not change: see docs/smoke-test.md. */
export const smokeTest = command({
  name: 'smoke-test',
  summary: 'Test this version before it becomes active',
  internal: true,
  options: {
    scratch: { type: 'string', value: 'folder', help: 'An empty folder for the test, by its full path' },
    backup: { type: 'string', value: 'folder', help: "A copy of the factory's Archon data to open" },
  },
  async run({ values, context: { manifest, out } }) {
    if (manifest === undefined) throw new Error('Only a release build can be tested, not the source');
    if (!values.scratch || !isAbsolute(values.scratch)) throw new Error('--scratch must name an empty folder by its full path');
    const release = dirname(realpathSync(process.execPath));
    const report = await runSmokeTest({ manifest, release, scratch: values.scratch, backup: values.backup });
    out(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  },
});
