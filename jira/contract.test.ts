import { beforeAll, describe, setDefaultTimeout } from 'bun:test';
import { describeJira, describeJiraOthers, type OtherPerson } from '../test/jira-contract.ts';
import { describeRealJira, extras, realJira, secondEmail, secondPerson } from './place.ts';

// A search can be behind for minutes.
setDefaultTimeout(400_000);

describeRealJira('the real Jira', () => describeJira(realJira, extras));

// The rules about other people need a second account that can see the project: docs/testing.md.
let other: OtherPerson;
const others = () => describeJiraOthers(realJira, () => other, extras);
if (secondEmail !== '') {
  describeRealJira('the real Jira, a second account', () => {
    beforeAll(async () => void (other = await secondPerson()));
    others();
  });
} else describe.skip('the real Jira, a second account (WOZKA_TEST_JIRA_SECOND is not set)', others);
