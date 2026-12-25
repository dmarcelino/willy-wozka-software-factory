import { type CredentialKind, type CredentialPlace, credentialStore, placeText } from '../credentials/store.ts';
import { SECRET } from '../credentials/secrets.ts';
import { GITHUB_TOKEN } from '../github/token.ts';
import { JIRA_TOKEN } from '../jira/token.ts';
import { layoutOf, resolveHome } from '../layout.ts';
import { atTerminal, hiddenAnswer } from './ask.ts';
import { type Command, UsageError } from './command.ts';

const NAME = 'credential';

/** What can be stored by this command. The key of a GitHub App has `wozka app-key`, which asks GitHub about it first. */
export const KINDS: readonly CredentialKind[] = [GITHUB_TOKEN, JIRA_TOKEN, SECRET];
const ACTIONS = ['set', 'remove'];
const kinds = KINDS.map(({ kind }) => kind);

/** Never with what was typed: somebody could have put the value there. */
const wrong = (what: string): UsageError => new UsageError(`${what} Nothing was done.`, NAME);
const EXPOSED = 'If it is a token or a secret, it is in the history of your shell now: make a new one where it came from, and store that one.';

/** Only tests take another place for credentials. */
export const credentialCommandFor = (elsewhere: CredentialPlace = {}): Command => ({
  name: NAME,
  summary: 'Store a GitHub token, a Jira token or a secret for tests, or remove one',
  details:
    'Actions:\n' +
    '  set <kind> <name>     Ask for the value in this terminal and store it, in the place of another of that name. What you type is not shown\n' +
    '  remove <kind> <name>  Remove it from every place in which the factory keeps it\n\n' +
    'Kinds:\n' +
    KINDS.map(({ kind, names }) => `  ${kind.padEnd(12)}  Its name is ${names}\n`).join('') +
    '\nOn macOS credentials are in the keychain. On Linux they are in the keyring of the desktop, or in a private file when there is no keyring to reach. More: docs/credentials.md.',
  arguments: [
    { name: 'action', help: ACTIONS.join(' or ') },
    { name: 'kind', help: kinds.join(', ') },
    { name: 'name', help: 'Which one it is. The value is never an argument: the command asks for it' },
  ],
  async run(argv, { env, out }) {
    // Not with `command`: that one shows an argument too many in its message.
    const [action, kindName, name, ...more] = argv;
    if (more.length > 0 || argv.some(argument => argument.startsWith('-'))) throw wrong(`This command takes an action, a kind and a name, and asks for the value itself. ${EXPOSED}`);
    if (action === undefined || !ACTIONS.includes(action)) throw wrong(`The action has to be ${ACTIONS.join(' or ')}.`);
    const kind = KINDS.find(({ kind }) => kind === kindName);
    if (kind === undefined) throw wrong(`The kind has to be one of ${kinds.join(', ')}.`);
    const account = name === undefined ? undefined : kind.account(name);
    if (account === undefined) throw wrong(`The name of a ${kind.kind} has to be ${kind.names}. The value does not belong there: the command asks for it. ${name === undefined ? '' : EXPOSED}`.trimEnd());

    const { service } = kind;
    const what = kind.what(account);
    const store = credentialStore(layoutOf(resolveHome(env)), env, elsewhere);
    if (action === 'remove') {
      const everywhere = await store.remove(service, account, what);
      out(everywhere ? `The ${what} is not stored any more.` : `The file with the ${what} is deleted. No keyring could be reached from here, so it may still be in one.`);
      return 0;
    }
    if (!atTerminal()) throw new Error(`Storing the ${what} needs a terminal, because you type the value there, and this was started without one. Nothing was stored`);
    const typed = await hiddenAnswer(`Type or paste the ${what}, then press Enter. It is not shown: `);
    if (typed === undefined || typed.trim() === '') throw new Error('No value was typed. Nothing was stored');
    const value = kind.from(typed);
    try {
      kind.check(account, value);
    } catch (error) {
      throw new Error(`Nothing was stored. ${(error as Error).message}`);
    }
    out(`The ${what} is ${placeText(await store.store(service, account, value, what))}.`);
    // Nobody saw it, and it can be a mistake of copying.
    if (value !== value.trim()) out('It begins or ends with a space or a tab, and that was kept.');
    return 0;
  },
});

export const credential = credentialCommandFor();
