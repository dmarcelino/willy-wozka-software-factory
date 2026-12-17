import { setDefaultTimeout } from 'bun:test';
import { describeGitHub } from '../test/github-contract.ts';
import { describeReal, realGitHub } from './place.ts';

setDefaultTimeout(120_000);

describeReal('the real GitHub', () => describeGitHub(realGitHub));
