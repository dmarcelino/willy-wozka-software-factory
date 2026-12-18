// Only the engine starts, cancels and reads Archon's runs of tickets (spec engine-runs, "One interface to the engine").
import { describe, expect, test } from 'bun:test';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempDir } from './helpers.ts';

const SRC = join(import.meta.dir, '..', 'src');

/** A call of one of Archon's commands for workflows, such as `['workflow', 'run', ...]`, in any quotes. */
const WORKFLOW_COMMAND = /['"`]workflow['"`]\s*,\s*['"`][a-z-]+['"`]/;
/** The methods of `Archon` that read runs, for the update and the smoke test. */
const READS_RUNS = /\.(activeRuns|openData)\(/;

/** May call Archon's commands for workflows: the engine, the smoke test, the update, and the two methods of `Archon` it uses. */
const ALLOWED = [/^engine\//, /^smoke-test\.ts$/, /^transition\.ts$/, /^archon\.ts$/];
const MAY_READ_RUNS = [/^smoke-test\.ts$/, /^transition\.ts$/, /^archon\.ts$/];

function sources(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts')).sort();
}

/** The files under `root` that break the rule, as paths from `root`. */
function outside(root: string): string[] {
  return sources(root).filter(name => {
    const text = readFileSync(join(root, name), 'utf8');
    if (WORKFLOW_COMMAND.test(text) && !ALLOWED.some(allowed => allowed.test(name))) return true;
    return READS_RUNS.test(text) && !MAY_READ_RUNS.some(allowed => allowed.test(name));
  });
}

describe('one interface to the engine', () => {
  test('no other source file calls Archon\'s commands for workflows', () => {
    expect(outside(SRC)).toEqual([]);
  });

  test('archon.ts calls them only in the two methods the update uses', () => {
    const text = readFileSync(join(SRC, 'archon.ts'), 'utf8');
    const lines = text.split('\n').filter(line => WORKFLOW_COMMAND.test(line));
    expect(lines.map(line => line.trim())).toEqual([
      "const answer = await this.json(['workflow', 'runs', '--all', '--status', status]);",
      "await this.json(['workflow', 'runs', '--all']);",
    ]);
  });

  test('a call planted in another file is found and named', () => {
    const root = tempDir();
    for (const [name, text] of Object.entries({
      'engine/archon-engine.ts': "archon.start(['workflow', 'run', name]);\n",
      'cli/cancel.ts': 'await archon.json(["workflow", "cancel", "--run", id]);\n',
      'poller/sneaky.ts': 'archon.run([`workflow`, `run`, name]);\n',
      'cli/update.ts': 'await archon.activeRuns();\n',
      'cli/fine.ts': "// The engine starts each workflow: docs/engine.md.\nconst words = ['workflow'];\n",
    })) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    expect(outside(root)).toEqual(['cli/cancel.ts', 'cli/update.ts', 'poller/sneaky.ts']);
  });
});
