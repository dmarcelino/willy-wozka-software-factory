import { expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noToken, replaceCommand, tokenCommand } from '../src/github/token.ts';
import { DRAWN } from '../src/outgoing/text.ts';
import { CI_RIGHTS, CI_UNREADABLE_COMMENT } from '../src/pull/notices.ts';
import { AUTHOR } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { ticketAtGitHub } from './ticket-at-github.ts';
import { REPO, TICKET } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const root = join(import.meta.dir, '..');
const doc = readFileSync(join(root, 'docs', 'github.md'), 'utf8');

test('the command for a token is the one that the error shows', () => {
  expect(doc).toContain(`\`\`\`bash\n${tokenCommand(REPO)}\n\`\`\``);
  expect(noToken(REPO).message).toEndWith(tokenCommand(REPO));
  // Anything behind `-w` would be taken for the token.
  expect(replaceCommand(REPO)).toBe(tokenCommand(REPO).replace(' -w', ' -U -w'));
  expect(replaceCommand(REPO)).toEndWith(' -w');
});

test('it says what the factory cannot see of a token, and what the search does not find', () => {
  expect(doc).toContain('**It cannot see** whether the token also reaches other repos, whether it may change workflow files');
  expect(doc).toContain('**It does not find** a value in another encoding, such as Base64, or one that is cut in parts');
});

test('it names every block that GitHub draws', () => {
  for (const language of DRAWN) expect(doc).toContain(`\`${language}\``);
});

test('the example works as written', async () => {
  const file = join(tempDir(), 'example.ts');
  writeFileSync(file, /```ts\n([\s\S]*?)```/.exec(doc)![1]!.replaceAll('../src/', `${root}/src/`));
  const { deliver } = (await import(file)) as { deliver: (...args: unknown[]) => Promise<string> };
  const made = await ticketAtGitHub();
  try {
    made.write({ 'src/cart.ts': 'two\n' });
    made.text('commit.md', 'Add a cart');
    made.text('pull-request.md', 'Add a cart\n\nIt works.');
    expect(await deliver(made.options, TICKET, AUTHOR)).toBe(`https://${REPO}/pull/101`);
    expect(made.gitHub.pulls).toMatchObject([{ title: 'Add a cart', draft: true, head: made.branch }]);
  } finally {
    await made.gitHub.stop();
  }
});

test('it names the right for ticket statuses, that it is optional, and what it reaches', () => {
  expect(doc).toContain('"Read and write" to **Projects**');
  expect(doc).toContain('GitHub grants it for every Project of that organization, not for one repo or one Project');
  expect(doc).toContain('Without it, everything else works');
  // What was tried, and what was not yet.
  expect(doc).toContain("GitHub's `projectItems` answers no item and no error");
  expect(doc).toContain('The settings of a fine-grained token of a personal account offer no right for Projects');
  expect(doc).toContain('**(unverified)** What GitHub answers for a Project of an organization when the token lacks the right, and that a token with the right moves a pull request\'s item');
});

test('it names the rights for reading CI, that they are optional, and claims nothing that was not tried', () => {
  expect(doc).toContain('Only for [pull requests you hand to the factory](#reading-ci), and optional, on a private repo: "Read-only" to **Commit statuses** and **Actions**');
  // The rights the comment names.
  expect(CI_RIGHTS.map(right => right.split(':')[0])).toEqual(['Commit statuses', 'Actions']);
  expect(doc).toContain('**Only reads.** No step that writes needs these rights');
  // What was tried with the real GitHub, and what was not.
  expect(doc).toContain('were each refused with 403, and GitHub named the rights `checks=read`, `statuses=read` and `actions=read`');
  expect(doc).toContain('The settings of a fine-grained token offer no right for check runs ("Checks")');
  expect(doc).toContain('the check runs are still refused with 403, the commit statuses and the workflow runs are read');
  expect(doc).toContain('The factory read the log of the failed job through the redirect that GitHub answers, whole and without the token');
  // The rights the comment names are those the doc names.
  expect(CI_UNREADABLE_COMMENT).toContain('commit statuses and Actions');
});
