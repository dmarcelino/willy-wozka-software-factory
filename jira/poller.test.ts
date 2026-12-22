// The poller, a comment of the factory and the statuses on the project made for tests. Only when asked for: docs/testing.md.
import { beforeAll, describe, setDefaultTimeout } from 'bun:test';
import type { OtherPerson } from '../test/jira-contract.ts';
import { describeJiraFlow, describeJiraFlowOfOthers } from '../test/jira-flow.ts';
import { describeRealJira, realJira, secondEmail, secondPerson } from './place.ts';

// Jira's search can be behind for minutes.
setDefaultTimeout(15 * 60_000);

describeRealJira('the poller on the real Jira', () => describeJiraFlow(realJira));

let other: OtherPerson;
const others = () => describeJiraFlowOfOthers(realJira, () => other);
if (secondEmail !== '') {
  describeRealJira('the poller on the real Jira, a second account', () => {
    beforeAll(async () => void (other = await secondPerson()));
    others();
  });
} else describe.skip('the poller on the real Jira, a second account (WOZKA_TEST_JIRA_SECOND is not set)', others);
