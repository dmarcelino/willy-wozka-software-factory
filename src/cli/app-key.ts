import { existsSync } from 'node:fs';
import { readMachineConfig } from '../config/machine.ts';
import { type CredentialPlace, credentialStore, placeText } from '../credentials/store.ts';
import { type AppIdentity, identify, quoted } from '../github/app.ts';
import { readKeyFile, storeAppKey } from '../github/app-key.ts';
import { layoutOf, resolveHome } from '../layout.ts';
import { visible, visibleName } from '../visible.ts';
import { command, type Command, UsageError } from './command.ts';

const NAME = 'app-key';

export interface AppKeyElsewhere extends CredentialPlace {
  /** The server of GitHub's API. */
  address?: string | undefined;
}

/** Only tests take another server and another place for the key. */
export const appKeyCommandFor = ({ address, ...place }: AppKeyElsewhere = {}): Command => command({
  name: NAME,
  summary: 'Store the private key of the GitHub App that posts for the factory',
  details:
    'Reads the file with the private key that GitHub gave you, asks GitHub with it whether it is the key of that app, and stores it in the keychain of macOS, or as docs/credentials.md says on Linux, in the place of another for the same app. ' +
    'It changes no setting, and leaves the file as it is: remove it afterwards. See docs/github-app.md.',
  arguments: [
    { name: 'id', help: 'The App ID, as the page of the app on GitHub shows it, such as 123456' },
    { name: 'file', help: 'The private key as GitHub gave it, a file that ends in .pem' },
  ],
  async run({ args: [given, file], context: { env, out, err } }) {
    const id = /^[1-9]\d{0,15}$/.test(given!) ? Number(given) : NaN;
    // Not repeated: somebody could have put the key there.
    if (!Number.isSafeInteger(id)) throw new UsageError('The id has to be the App ID, a whole number of at least 1', NAME);
    const key = readKeyFile(file!);
    const app = await identify({ id, address }, key);
    if (app.id !== id) throw new Error(`The key belongs to the app ${app.id} and not to the app ${id}, so nothing was stored.`);
    const layout = layoutOf(resolveHome(env));
    const where = await storeAppKey(credentialStore(layout, env, place), id, key);
    out(`The key of the GitHub App "${visibleName(app.name)}" (${id}), which belongs to ${visibleName(app.owner)}, is ${placeText(where)}.`);
    for (const line of rightsToChange(app)) out(line);
    const named = isNamed(layout.config, id, err);
    // The command and not a line for the file: a second `apps` there would take the place of the first without a word.
    const owner = /^[A-Za-z0-9-]+$/.test(app.owner) ? app.owner : '<owner>';
    if (!named) out(`Name it in the machine configuration, for the owner of the repos it posts in:\n\nwozka config set apps.${owner} '{ id: ${id} }'\n\nThat puts this line under \`apps\` in config.yaml: ${owner}: { id: ${id} }\n`);
    out(`Now remove the file ${visible(file!)}: whoever has it can write as the app. It was not changed.`);
    return 0;
  },
});

export const appKey = appKeyCommandFor();

/** What is left to do about the app's rights before the factory uses it. */
function rightsToChange({ missing, tooMuch }: AppIdentity): string[] {
  const left = [missing.length > 0 && `It still needs ${quoted(missing)}.`, tooMuch.length > 0 && `It may do more than it needs: take away ${quoted(tooMuch)}.`].filter(line => line !== false);
  return left.length === 0 ? [] : [`The factory does not use the app yet. ${left.join(' ')} Change that on the page of the app on GitHub, under "Permissions & events".`];
}

/** Whether the machine configuration names the app. The key is stored, so a file with a mistake is only said. */
function isNamed(config: string, id: number, err: (line: string) => void): boolean {
  if (!existsSync(config)) return false;
  try {
    return Object.values(readMachineConfig(config).apps).some(app => app.id === id);
  } catch (error) {
    err((error as Error).message);
    return false;
  }
}
