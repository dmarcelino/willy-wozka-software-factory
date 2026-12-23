// A factory that is killed while it makes or removes the worktrees of a ticket with several repos.
import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { worktreesOf } from '../src/state/worktrees.ts';
import { removeWorktree } from '../src/worktree/worktrees.ts';
import { ensure, leftInClones, OTHER, PATHS, read, REPOS, states, superprojectFactory, TICKET } from './superproject-at.ts';

describe('making them', () => {
  for (const step of ['recorded', 'added', 'ready'] as const) {
    for (const count of step === 'recorded' ? [1] : [1, 2, 3]) {
      test(`killed at '${step}' for the ${count}. time, the next call finishes it`, async () => {
        const at = await superprojectFactory();
        const killed = await at.drive('ensure', step, { count });
        expect(killed.code).not.toBe(0);
        const done = states(at).filter(([, state]) => state === 'ready').map(([path]) => path as string);
        for (const path of done) at.write({ [join(path, 'kept.txt')]: 'kept\n' });
        await ensure(at);
        expect(states(at)).toEqual(PATHS.map(path => [path, 'ready']));
        for (const path of done) expect(read(at, join(path, 'kept.txt'))).toBe('kept\n');
        expect(read(at, 'libs/api/src/api.ts')).toBe('latest\n');
        expect(read(at, 'services/app/latest.txt')).toBe('latest\n');
        expect((await leftInClones(at)).length).toBe(2 * REPOS.length);
      });
    }
  }
});

describe('removing them', () => {
  for (const step of ['removing', 'folder gone', 'data gone', 'branch gone'] as const) {
    for (const count of [1, 2, 3]) {
      test(`killed at '${step}' for the ${count}. time, the next call finishes it`, async () => {
        const at = await superprojectFactory();
        await ensure(at);
        await ensure(at, OTHER);
        expect((await at.drive('remove', step, { count })).code).not.toBe(0);
        // Nothing opens a ticket that has lost a part.
        await expect(ensure(at)).rejects.toThrow(/being removed/);
        await removeWorktree(at.options, TICKET);
        expect(existsSync(at.folder())).toBe(false);
        expect(worktreesOf(at.store, TICKET)).toEqual([]);
        expect((await leftInClones(at)).filter(line => /\/platform\/12(\/|$)|wozka\/12-/.test(line))).toEqual([]);
        expect(states(at, OTHER)).toEqual(PATHS.map(path => [path, 'ready']));
      });
    }
  }
});
