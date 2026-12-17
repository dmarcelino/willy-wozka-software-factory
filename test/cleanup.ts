// Preloaded by the test scripts, because only there afterAll runs after all test files.
import { afterAll } from 'bun:test';
import { removeTempDirs } from './helpers.ts';

// The folders of a whole run can take longer than the usual 5 seconds.
afterAll(removeTempDirs, 120_000);
