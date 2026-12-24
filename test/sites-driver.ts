// Sets the list of sites of a sandbox from source and kills itself after a number of changes to its rules, as a crash would.
// Usage: sites-driver.ts <sbx> <sandbox> <number of changes> <JSON with the sites> [sign-in of Codex, when it is the agent]
import type { CodexSignIn } from '../src/agents.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { CODEX_PROVIDERS } from '../src/sandbox/sites.ts';

const [program, name, limit, sites, signIn] = process.argv.slice(2) as [string, string, string, string, CodexSignIn?];
let changes = 0;
const driver = new SbxDriver({
  program,
  onRuleChange: () => {
    if (++changes === Number(limit)) process.kill(process.pid, 'SIGKILL');
  },
});
await driver.setSites(name, JSON.parse(sites), undefined, signIn && CODEX_PROVIDERS[signIn]);
