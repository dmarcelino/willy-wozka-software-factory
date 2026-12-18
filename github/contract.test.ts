import { setDefaultTimeout } from 'bun:test';
import { describe } from 'bun:test';
import { describeGitHub, describeGitHubProjects } from '../test/github-contract.ts';
import { describeReal, named, realGitHub, tokens } from './place.ts';

setDefaultTimeout(120_000);

describeReal('the real GitHub', () => describeGitHub(realGitHub));

// An issue of the repo for tests on a Project of the developer's: docs/testing.md.
const projectIssue = Number(process.env.WOZKA_TEST_GITHUB_PROJECT_ISSUE ?? '');
if (Number.isSafeInteger(projectIssue) && projectIssue > 0) describeReal('the real GitHub, Projects', () => describeGitHubProjects(() => ({ repo: named, tokens, issue: projectIssue })));
else describe.skip('the real GitHub, Projects (WOZKA_TEST_GITHUB_PROJECT_ISSUE is not set)', () => describeGitHubProjects(() => ({ repo: named, tokens, issue: 0 })));
