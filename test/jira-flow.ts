// The poller, the factory's comment and the statuses on an issue of a project made for tests: run by test/jira-flow.test.ts
// with the stand-in for Jira, and by jira/poller.test.ts with the real one. GitHub has no part in it.
import { expect, test } from 'bun:test';
import { moveStatus, postOnIssue } from '../src/host-steps/host-steps.ts';
import { Jira } from '../src/jira/api.ts';
import { type JiraReader, type JiraRecorded, newJiraMemory, readJira } from '../src/poller/jira/read.ts';
import { readRecord } from '../src/poller/thread.ts';
import { openTicket } from '../src/sandbox/ticket-sandbox.ts';
import { eventsOf } from '../src/state/events.ts';
import { findTicket, moveTicket, type Ref } from '../src/state/tickets.ts';
import type { JiraPlace, OtherPerson } from './jira-contract.ts';
import { REPO, ticketFactory } from './ticket-factory.ts';
import { writeConfig } from './ticket-at-jira.ts';

const TRIGGER = 'wozka-contract-trigger';
const paragraph = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

/** A factory whose poller reads the place's project, after the first pass, which only sets where reading starts. */
async function flowAt(place: JiraPlace) {
  const { site, email, tokens, address, project } = place;
  const at = await ticketFactory();
  writeConfig(at.layout.config, `jira:\n  ${site}: { email: ${email} }\ntrigger: { mode: label, label: ${TRIGGER} }\nprojects:\n  - repo: ${REPO}\n    tracker: { jira: ${site}, project: ${project} }\n`);
  const jira = new Jira({ site, email, tokens, address });
  const me = await jira.myself();
  const said: string[] = [];
  const reader: JiraReader = {
    site, project, repos: [REPO], store: at.store, layout: at.layout, jira, who: { developer: me.id, people: new Set() }, labels: { trigger: TRIGGER, approved: 'approved', mode: 'label' },
    informs: { inform: undefined, roleMembers: new Set() }, gitHubOf: () => undefined, memory: newJiraMemory(), say: line => said.push(line),
  };
  const all: JiraRecorded[] = [];
  const pass = async () => void all.push(...(await readJira(reader)));
  await pass();
  /** Passes until it was seen. Jira's search can be behind for minutes; the stand-in's is not. */
  const until = async (found: () => boolean, what: string) => {
    for (const ends = Date.now() + (address === undefined ? 5 * 60_000 : 2000); Date.now() < ends; await Bun.sleep(address === undefined ? 10_000 : 50)) {
      await pass();
      if (found()) return;
    }
    throw new Error(`Not seen: ${what}`);
  };
  const eventOf = (key: string, kind: string) => () => all.some(event => event.thread === key && event.kind === kind);
  return { ...at, jira, me, said, all, pass, until, eventOf, steps: { ...at.options, jiraTokens: tokens, jiraAddress: address } };
}

/** An issue made for one test, and deleted after it. */
async function withIssue(place: JiraPlace, work: (issue: { id: string; key: string }) => Promise<void>): Promise<void> {
  const issue = await place.acts.create({ summary: 'Contract: made by the tests of the factory' });
  try {
    await work(issue);
  } finally {
    await place.clean([issue.id]);
  }
}

export function describeJiraFlow(place: () => JiraPlace): void {
  test('the developer triggers and comments: both are events, and a comment of the factory is none', () => withIssue(place(), async ({ id, key }) => {
    const at = await flowAt(place());
    await place().acts.labels(id, { add: [TRIGGER] });
    await at.until(at.eventOf(key, 'triggered'), `the trigger of ${key}`);
    const ref: Ref = { tracker: place().site, key };
    expect(readRecord(at.options, ref)).toMatchObject({ title: 'Contract: made by the tests of the factory' });
    const own = await postOnIssue(at.steps, ref, 'A **comment** of the factory, with a link to https://acme.example/ and `code`.', 'a test');
    const comment = await place().acts.comment(id, paragraph('a comment of the developer'));
    await at.until(at.eventOf(key, 'comment'), `the comment on ${key}`);
    expect(eventsOf(at.store, ref).filter(({ kind }) => kind === 'comment').map(event => event.key)).toEqual([`comment-${comment}`]);
    expect(own.id).not.toBe(`comment-${comment}`);
  }));

  test('the statuses move forward, or the issue says once that there is no way', () => withIssue(place(), async ({ id, key }) => {
    const at = await flowAt(place());
    await place().acts.labels(id, { add: [TRIGGER] });
    await at.until(at.eventOf(key, 'triggered'), `the trigger of ${key}`);
    const ref: Ref = { tracker: place().site, key };
    moveTicket(at.store, ref, 'triage', 'spec');
    await openTicket(at.options, ref, { repo: REPO, title: 'Contract' });
    for (const moment of ['started', 'review'] as const) {
      const { issue } = await moveStatus(at.steps, ref, moment);
      expect(['moved', 'no-transition']).toContain(issue!.result);
      const now = (await at.jira.issue(id))!.status;
      if (issue!.result === 'moved') expect(now.name).toBe(issue!.to!);
      else expect((await at.jira.comments(id)).length).toBeGreaterThan(0);
      expect(now.category).not.toBe('done');
      expect(['already', 'no-transition']).toContain((await moveStatus(at.steps, ref, moment)).issue!.result);
    }
    expect(findTicket(at.store, ref)?.stage).toBe('build');
  }));
}

/** What another account does. */
export function describeJiraFlowOfOthers(place: () => JiraPlace, other: () => OtherPerson): void {
  test('escape: a comment of somebody else is no event, and a trigger label by them neither; control: the developer\'s are', () => withIssue(place(), async ({ id, key }) => {
    const at = await flowAt(place());
    if (other().edits) {
      await other().label(id, TRIGGER);
      await at.until(() => at.said.some(line => line.includes(key)), `that the trigger of ${key} was ignored`);
      expect(at.all).toEqual([]);
      await place().acts.labels(id, { remove: [TRIGGER] });
    }
    await place().acts.labels(id, { add: [TRIGGER] });
    await at.until(at.eventOf(key, 'triggered'), `the trigger of ${key}`);
    await other().comment(id, paragraph('from somebody else'));
    const mine = await place().acts.comment(id, paragraph('from the developer'));
    await at.until(at.eventOf(key, 'comment'), `the comment on ${key}`);
    const ref: Ref = { tracker: place().site, key };
    expect(eventsOf(at.store, ref).filter(({ kind }) => kind === 'comment').map(event => event.key)).toEqual([`comment-${mine}`]);
  }));
}
