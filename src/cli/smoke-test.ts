import { realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { isCheckSandboxName } from '../check-sandbox.ts';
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
    state: { type: 'string', value: 'file', help: "A copy of the factory's state store, by its full path. The test changes it" },
    sbx: { type: 'string', value: 'program', help: "The user's sbx, by its full path. Without it, checks in a sandbox are skipped" },
    'git-lfs': { type: 'string', value: 'program', help: "The user's git-lfs, by its full path. Without it, the check of Git LFS is left out" },
    'sandbox-name': { type: 'string', value: 'name', help: 'What to call the sandbox of the checks: wozka-check-<hex digits>' },
  },
  async run({ values, context: { manifest, out } }) {
    if (manifest === undefined) throw new Error('Only a release build can be tested, not the source');
    if (!values.scratch || !isAbsolute(values.scratch)) throw new Error('--scratch must name an empty folder by its full path');
    if (values.state !== undefined && !isAbsolute(values.state)) throw new Error('--state must name a file by its full path');
    if (values.sbx !== undefined && !isAbsolute(values.sbx)) throw new Error('--sbx must name a program by its full path');
    const gitLfs = values['git-lfs'];
    if (gitLfs !== undefined && !isAbsolute(gitLfs)) throw new Error('--git-lfs must name a program by its full path');
    const sandboxName = values['sandbox-name'];
    if (sandboxName !== undefined && !isCheckSandboxName(sandboxName)) throw new Error('--sandbox-name must be wozka-check-<hex digits>');
    const release = dirname(realpathSync(process.execPath));
    const { scratch, backup, state, sbx } = values;
    const report = await runSmokeTest({ manifest, release, scratch, backup, state, sbx, gitLfs, sandboxName });
    out(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  },
});
