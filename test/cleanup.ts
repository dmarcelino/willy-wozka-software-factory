// Preloaded by the test scripts, because only there afterAll runs after all test files.
import { afterAll } from 'bun:test';
import { removeTempDirs } from './helpers.ts';

afterAll(removeTempDirs);
