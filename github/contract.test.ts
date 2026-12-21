import { setDefaultTimeout } from 'bun:test';
import { describe } from 'bun:test';
import { describeGitHub, describeGitHubCi, describeGitHubProjects, describeGitHubPullProjects } from '../test/github-contract.ts';
import { describeReal, named, realGitHub, tokens } from './place.ts';

setDefaultTimeout(120_000);

describeReal('the real GitHub', () => describeGitHub(realGitHub));

// An issue of the repo for tests on a Project of the developer's: docs/testing.md.
const projectIssue = Number(process.env.WOZKA_TEST_GITHUB_PROJECT_ISSUE ?? '');
if (Number.isSafeInteger(projectIssue) && projectIssue > 0) describeReal('the real GitHub, Projects', () => describeGitHubProjects(() => ({ repo: named, tokens, issue: projectIssue })));
else describe.skip('the real GitHub, Projects (WOZKA_TEST_GITHUB_PROJECT_ISSUE is not set)', () => describeGitHubProjects(() => ({ repo: named, tokens, issue: 0 })));

// A pull request of that repo on such a Project, for a pull request handed to the factory: docs/testing.md.
const projectPull = Number(process.env.WOZKA_TEST_GITHUB_PROJECT_PULL ?? '');
if (Number.isSafeInteger(projectPull) && projectPull > 0) describeReal('the real GitHub, Projects of a pull request', () => describeGitHubPullProjects(() => ({ repo: named, tokens, issue: projectPull })));
else describe.skip('the real GitHub, Projects of a pull request (WOZKA_TEST_GITHUB_PROJECT_PULL is not set)', () => describeGitHubPullProjects(() => ({ repo: named, tokens, issue: 0 })));

// Reading CI: what the token may read is the developer's choice, so they say it: docs/testing.md.
const ciRights = process.env.WOZKA_TEST_GITHUB_CI_RIGHTS;
if (ciRights === 'none' || ciRights === 'read') describeReal(`the real GitHub, CI (rights: ${ciRights})`, () => describeGitHubCi(() => ({ ...realGitHub(), ciRights }), { log: process.env.WOZKA_TEST_GITHUB_CI_LOG || undefined }));
else describe.skip('the real GitHub, CI (WOZKA_TEST_GITHUB_CI_RIGHTS is not none or read)', () => describeGitHubCi(() => ({ ...realGitHub(), ciRights: 'none' }), { log: 'never read' }));
