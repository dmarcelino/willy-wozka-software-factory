// `wozka config` with stand-ins for GitHub and Jira, for tests in a process of its own. WOZKA_TEST_GITHUB and
// WOZKA_TEST_JIRA are their addresses. WOZKA_TEST_KILL_AT kills it with SIGKILL at that step of the writing.
import { runCli } from '../src/cli.ts';
import { configCommand } from '../src/cli/config.ts';
import { applyPlan, planChange } from '../src/control/config-change.ts';
import { TERMINAL } from '../src/control/source.ts';
import { layoutOf } from '../src/layout.ts';
import { TOKEN } from './stand-in-github.ts';
import { JIRA_TOKEN } from './stand-in-jira.ts';

const { WOZKA_TEST_GITHUB: address, WOZKA_TEST_JIRA: jiraAddress, WOZKA_TEST_KILL_AT: killAt, WOZKA_HOME: home } = process.env;
if (killAt !== undefined) {
  const layout = layoutOf(home!);
  const [action, key, value] = process.argv.slice(2) as ['set', string, string];
  const onStep = (step: string) => {
    if (step === killAt) process.kill(process.pid, 'SIGKILL');
  };
  await applyPlan(planChange(layout.config, { action, key, value })!, { layout, source: TERMINAL, onStep });
} else {
  process.exitCode = await runCli(process.argv.slice(2), { manifest: undefined, env: process.env, out: line => console.log(line), err: line => void process.stderr.write(`${line}\n`) }, [
    configCommand({ tokens: async () => TOKEN, address, jiraTokens: async () => JIRA_TOKEN, jiraAddress }),
  ]);
}
