import { afterAll, beforeAll, describe, setDefaultTimeout } from 'bun:test';
import type { JiraPlace } from './jira-contract.ts';
import { describeJiraFlow, describeJiraFlowOfOthers } from './jira-flow.ts';
import { otherAt, placeAt } from './jira-place-at.ts';
import { type StandInJira, standInJira } from './stand-in-jira.ts';

setDefaultTimeout(60_000);

describe('the poller, a comment and the statuses, with the stand-in for Jira', () => {
  let jira: StandInJira;
  let made: JiraPlace;
  beforeAll(async () => {
    jira = await standInJira();
    made = placeAt(jira);
  });
  afterAll(() => jira.stop());
  describeJiraFlow(() => made);
  describe('somebody who can edit issues', () => describeJiraFlowOfOthers(() => made, () => otherAt(jira, 'bob', true)));
  describe('somebody who can only comment', () => describeJiraFlowOfOthers(() => made, () => otherAt(jira, 'eve', true)));
});
