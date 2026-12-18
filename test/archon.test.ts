// `Archon.start`: a run in the foreground, as the engine starts it. With a stand-in program; the rest of `Archon` is
// in test/factory-folder.test.ts.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Archon, type ArchonPlace } from '../src/archon.ts';
import { tempDir, writeProgram } from './helpers.ts';

function standIn(script: string): ArchonPlace & { marks: string } {
  const dir = tempDir();
  const place = {
    program: join(dir, 'archon'), home: join(dir, 'home'), launch: join(dir, 'launch'), tmp: join(dir, 'tmp'), claude: join(dir, 'bin', 'claude'),
    sbx: '/made/up/sbx', gitLfs: '/made/up/git-lfs', author: { name: 'Ana Lima', email: 'ana@acme.example' }, marks: join(dir, 'marks'),
  };
  for (const path of [place.home, place.launch, place.tmp, place.marks]) mkdirSync(path);
  writeProgram(place.program, `#!/bin/bash\nmarks="${place.marks}"\n${script}`);
  return place;
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(50);
  if (!done()) throw new Error('It did not come to that');
};

describe('a run in the foreground', () => {
  test('in the launch folder, with the author, git-lfs and sbx in its environment, and the end of its output', async () => {
    const place = standIn('echo "folder=$(/bin/pwd -P)"; echo "arguments=$*"; env | sort; echo "to stderr" >&2; exit 3');
    const running = new Archon(place).start(['workflow', 'run', 'build']);
    expect(running.pid).toBeGreaterThan(0);
    const { code, output } = await running.ended;
    expect(code).toBe(3);
    expect(output).toContain(`folder=${place.launch}\n`);
    expect(output).toContain('arguments=workflow run build\n');
    for (const line of ['WOZKA_AUTHOR_NAME=Ana Lima', 'WOZKA_AUTHOR_EMAIL=ana@acme.example', 'WOZKA_GIT_LFS=/made/up/git-lfs', 'WOZKA_SBX=/made/up/sbx', `ARCHON_HOME=${place.home}`]) {
      expect(output).toContain(`${line}\n`);
    }
    expect(output).toContain('to stderr');
  });

  test('SIGINT reaches the program and everything in its process group', async () => {
    // A child in the foreground: a job in the background of a script would ignore SIGINT.
    const place = standIn(`
      export marks
      trap 'echo program > "$marks/program"; exit 130' INT
      /bin/bash -c 'trap "echo child > \\"\\$marks/child\\"; exit 130" INT; touch "$marks/ready"; while :; do sleep 0.1; done'`);
    const running = new Archon(place).start(['workflow', 'run', 'build']);
    await until(() => existsSync(join(place.marks, 'ready')));
    running.signal('SIGINT');
    const { code } = await running.ended;
    expect(code).toBe(130);
    expect(readFileSync(join(place.marks, 'program'), 'utf8')).toBe('program\n');
    expect(readFileSync(join(place.marks, 'child'), 'utf8')).toBe('child\n');
  });

  test('keeps the end of a long output', async () => {
    const place = standIn('for i in $(seq 1 20000); do echo "line $i of the run"; done');
    const { output } = await new Archon(place).start(['workflow', 'run', 'build']).ended;
    expect(output.length).toBeLessThanOrEqual(64_000);
    expect(output).toContain('line 20000 of the run\n');
    expect(output).not.toContain('line 1 of the run\n');
  });

  test('does not start when its folder holds a file, or its settings set something of the factory\'s', () => {
    const planted = standIn('touch "$marks/started"');
    writeFileSync(join(planted.launch, '.env'), '');
    expect(() => new Archon(planted).start(['workflow', 'run', 'build'])).toThrow('must stay empty');
    const settings = standIn('touch "$marks/started"');
    writeFileSync(join(settings.home, '.env'), 'WOZKA_AUTHOR_NAME=someone\n');
    expect(() => new Archon(settings).start(['workflow', 'run', 'build'])).toThrow('WOZKA_AUTHOR_NAME');
    expect(existsSync(join(planted.marks, 'started')) || existsSync(join(settings.marks, 'started'))).toBe(false);
  });
});
