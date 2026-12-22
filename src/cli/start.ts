import { TERMINAL } from '../control/source.ts';
import { HOW_TO_NAME, isNameOfWork, startWork, type StartOptions } from '../control/start.ts';
import { watchLine } from '../control/watching.ts';
import { nameOf } from '../sandbox/shell.ts';
import { openStore } from '../state/store.ts';
import { lineName } from '../state/tickets.ts';
import { visibleName } from '../visible.ts';
import { factoryIn } from './approvals.ts';
import { margin } from './ask.ts';
import { type Command, command, UsageError } from './command.ts';

// Starts work on an issue or a pull request without a label: docs/poller.md, "Started from your machine".

const NAME = 'start';

/** Only tests take GitHub, Jira and the tokens from elsewhere. */
export const startCommand = (elsewhere: Pick<StartOptions, 'tokens' | 'address' | 'jiraTokens' | 'jiraAddress'> = {}): Command => command({
  name: NAME,
  summary: 'Start work on an issue or a pull request, without the trigger label',
  details:
    'Takes an open issue or pull request on GitHub, or an open issue in Jira, that belongs to a project of the machine configuration, and records it as triggered by you. ' +
    'From then on it is a ticket like one that you labelled and assigned to yourself. Nothing is changed on GitHub or in Jira.\n' +
    'You vouch for its title, text and comments as they are at that moment, so read it first. What people who cannot start work write afterwards is held back. ' +
    'wozka watch does the work: when it does not run, the work begins once it does. More: docs/poller.md.',
  arguments: [{ name: 'what', help: 'github.com/acme/webshop/12, the web address of an issue or a pull request, the key of a Jira issue such as PLAT-7, or a number alone when one repo is configured' }],
  options: { json: { type: 'boolean', help: 'Answer in JSON, without the title and the author' } },
  async run({ values, args: [what], context: { env, out } }) {
    if (!isNameOfWork(what!.trim())) throw new UsageError(`'${visibleName(what!.slice(0, 200))}' is no name of work. ${HOW_TO_NAME}`, NAME);
    const layout = factoryIn(env);
    const store = openStore(layout);
    try {
      const { result, ticket, url, title, author, stage, watching } = await startWork({ ...elsewhere, layout, store, source: TERMINAL }, what!);
      if (values.json) {
        out(JSON.stringify({ result, ticket: nameOf(ticket), url, stage, watching }, null, 2));
        return 0;
      }
      if (result === 'open') {
        out(`${lineName(ticket)} is a ticket already, in the stage ${stage}. Nothing was changed.`);
        out(url);
        return 0;
      }
      out(`${lineName(ticket)} was started.`);
      // Somebody else wrote these two.
      const columns = process.stdout.columns || 80;
      for (const [front, text] of [['  title:  ', title], ['  author: ', author]] as const) out(margin(front, visibleName(text ?? '(unknown)'), columns).join('\n'));
      out(url);
      out(watchLine(watching, 'its work begins'));
      return 0;
    } finally {
      store.close();
    }
  },
});

export const start = startCommand();
