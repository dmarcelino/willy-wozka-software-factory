// A workflow the factory comes with, as a script for the stand-in Archon: the host steps of its own file, each in a process
// of its own as Archon runs them, with a script in the place of each agent. For tests of what a workflow does when a step is
// refused, without the real Archon. e2e/ runs the same files with the real one.
import { join } from 'node:path';
import { BUILT_IN } from '../src/engine/built-in.ts';

interface Node { id: string; depends_on?: string[]; bash?: string; command?: string; when?: string; trigger_rule?: string }
interface At { place: string; layout: { home: string }; at: { sbx: { program: string } } }

/** `agents` are the scripts by the name of their command. A step after one that failed does not run, and the run fails. */
export function builtInSteps(at: At, workflow: string, agents: Record<string, string>): string {
  const { nodes } = Bun.YAML.parse(BUILT_IN.workflows[`${workflow}.yaml`]!) as { nodes: Node[] };
  const env = { WOZKA_HOME: at.layout.home, WOZKA_SBX: at.at.sbx.program, WOZKA_TEST_GITHUB_AT: at.place, WOZKA_AUTHOR_NAME: 'Ana', WOZKA_AUTHOR_EMAIL: 'ana@acme.example' };
  const lines = ['set -e', ...Object.entries(env).map(([name, value]) => `export ${name}='${value}'`), `wozka() { '${process.execPath}' --no-env-file '${join(import.meta.dir, 'host-step-main.ts')}' "$@"; }`];
  const conditional = new Map<string, string>();
  for (const { id, bash, command, when, trigger_rule, depends_on = [] } of nodes) {
    if (bash === undefined && agents[command!] === undefined) throw new Error(`There is no script for ${command}`);
    const run = bash === undefined ? ` ${agents[command!]}` : bash.replace('"$WOZKA_BIN/wozka"', 'wozka');
    const [, step, word] = /^\$(\w+)\.output == '([\w-]+)'$/.exec(when ?? '') ?? [];
    if (when !== undefined && step === undefined) throw new Error(`The condition of ${id} is not known here`);
    const condition = step === undefined ? (trigger_rule === undefined ? depends_on.map(name => conditional.get(name)).find(Boolean) : undefined) : `[ "$out_${step}" = ${word} ]`;
    if (condition !== undefined) conditional.set(id, condition);
    const call = `out_${id.replaceAll('-', '_')}=$(${run}); printf '%s\\n' "$out_${id.replaceAll('-', '_')}"`;
    lines.push(condition === undefined ? call : `if ${condition}; then ${call}; fi`);
  }
  return lines.join('\n');
}
