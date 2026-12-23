// The end of a ticket with several repos when GitHub refuses a part of it or gives no answer (spec
// superproject-pull-requests, "GitHub refuses", ticket-close, "Several repos"): the rest of test/superproject-end.test.ts.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { API, BRANCH, PLATFORM } from './superproject-at.ts';
import { stopSuperproject } from './superproject-at-github.ts';
import { inReview, isGone } from './superproject-close-at.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

describe('all merged, and GitHub does not do all of it', () => {
  test('GitHub refuses to close the issue: the ticket still ends, and wozka watch says that it is open and why', async () => {
    const at = await inReview();
    at.platform.intercept = request => (request.method === 'PATCH' && request.url.endsWith('/issues/12') ? Response.json({ message: 'Resource not accessible' }, { status: 403 }) : undefined);
    await at.merge(API);
    await at.merge(PLATFORM);
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.issue().state).toBe('open');
    expect(at.err.some(line => line.includes('its issue is still open') && line.includes('403'))).toBe(true);
    await isGone(at);
  });

  test('GitHub gives no answer for the issue: nothing is removed, and the next pass ends the ticket', async () => {
    const at = await inReview();
    at.platform.intercept = request => (request.method === 'PATCH' ? new Response('oops', { status: 502 }) : undefined);
    await at.merge(API);
    await at.merge(PLATFORM);
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(existsSync(at.folder())).toBe(true);
    at.platform.intercept = undefined;
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.issue().state).toBe('closed');
  });

  test('a refusal to delete one branch does not keep the others', async () => {
    const at = await inReview();
    at.platform.protectedBranches.add(BRANCH);
    await at.merge(API);
    await at.merge(PLATFORM);
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(await at.onGitHub(PLATFORM)).not.toBe('');
    expect(await at.onGitHub(API)).toBe('');
  });

  test('no answer for one branch: the others are deleted, and the ticket ends at the next pass', async () => {
    const at = await inReview();
    at.platform.intercept = request => (request.method === 'DELETE' ? new Response('oops', { status: 502 }) : undefined);
    await at.merge(API);
    await at.merge(PLATFORM);
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(await at.onGitHub(API)).toBe('');
    at.platform.intercept = undefined;
    await at.pass();
    expect(at.stage()).toBe('ended');
    await isGone(at);
  });
});
