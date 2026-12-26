import { setDefaultTimeout } from 'bun:test';
import { describe } from 'bun:test';
import { GitHub } from '../src/github/api.ts';
import { storedAppKeys } from '../src/github/app-key.ts';
import { describeGitHub, describeGitHubApp, describeGitHubCi, describeGitHubEditsOfOthers, describeGitHubProjects, describeGitHubPullProjects } from '../test/github-contract.ts';
import { asDeveloper, asHolder, credentials, describeReal, named, realGitHub, SECOND, tokens } from './place.ts';

setDefaultTimeout(120_000);

describeReal('the real GitHub', () => describeGitHub(realGitHub));

// An edit by somebody else needs the second account: docs/testing.md.
const secondToken = named === '' ? undefined : await credentials.read(SECOND, named.toLowerCase(), 'the token of the second account');
const ofOthers = () => describeGitHubEditsOfOthers(() => ({
  ...realGitHub(),
  other: {
    editText: async (number, fields) => void (await asHolder(secondToken!, 'PATCH', `/issues/${number}`, fields)),
    id: async () => (await new GitHub({ repo: named, tokens: async () => secondToken }).tokenOwner()).id,
  },
}));
if (named === '' || secondToken !== undefined) describeReal('the real GitHub, edits of another account', ofOthers);
else describe.skip('the real GitHub, edits of another account (no token of a second account)', ofOthers);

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

// The developer's GitHub App for tests, installed on the repo for tests, with its key in the credential store: docs/testing.md.
const appId = Number(process.env.WOZKA_TEST_GITHUB_APP ?? '');
const withApp = () => describeGitHubApp(() => ({
  ...realGitHub(), app: { id: appId, keys: storedAppKeys(credentials) },
  // A public repo of GitHub's own, which no app of the developer's can be installed on. Nothing is written there.
  without: 'github.com/octocat/hello-world',
  approve: async number => (await asDeveloper('POST', `/pulls/${number}/reviews`, { event: 'APPROVE' })).id,
}));
if (Number.isSafeInteger(appId) && appId > 0) describeReal('the real GitHub, a GitHub App', withApp);
else describe.skip('the real GitHub, a GitHub App (WOZKA_TEST_GITHUB_APP is not set)', withApp);
