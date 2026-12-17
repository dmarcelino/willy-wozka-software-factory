// Sets the list of sites of a sandbox from source and kills itself after a number of changes to its rules, as a crash would.
// Usage: sites-driver.ts <sbx> <sandbox> <number of changes> <JSON with the sites>
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';

const [program, name, limit, sites] = process.argv.slice(2) as [string, string, string, string];
let changes = 0;
const driver = new SbxDriver({
  program,
  onRuleChange: () => {
    if (++changes === Number(limit)) process.kill(process.pid, 'SIGKILL');
  },
});
await driver.setSites(name, JSON.parse(sites));
