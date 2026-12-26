// Programs in the place of `busctl` and `secret-tool`, with a keyring in a folder of the test. They imitate only the calls
// of src/credentials/keyring.ts, and what they answer is held against the real ones by test/keyring-contract.ts.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KeyringPlace } from '../src/credentials/keyring.ts';
import { tempDir, writeProgram } from './helpers.ts';

/** `no bus` is a session without D-Bus, `no program` one in which nobody has keyrings, `no keyring` one in which none was made yet. */
export type KeyringIs = 'no bus' | 'no program' | 'no keyring' | 'locked' | 'open' | 'hangs';

export interface KeyringUnderTest {
  env: Record<string, string>;
  place: KeyringPlace;
}

export interface StandInKeyring extends KeyringUnderTest {
  /** Changes the state, for the calls from now on. */
  become(state: KeyringIs | 'no default' | 'other answer'): void;
  /** The arguments of every call, one call a line, with the name of the program in front. */
  args(): string;
  /** What came on standard input, of all calls. */
  input(): string;
  /** The value of an item, or undefined. */
  value(service: string, account: string): string | undefined;
  set(service: string, account: string, value: string): void;
  /** Each item as `<service> <account>`. */
  items(): string[];
}

/** `instead` is stored in the place of each value, with 0 as the exit code. */
export function standInKeyring(state: KeyringIs = 'open', { instead }: { instead?: string } = {}): StandInKeyring {
  const dir = tempDir();
  mkdirSync(join(dir, 'items'));
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
  const file = (service: string, account: string) => join('items', `${service} ${account.replaceAll('/', ':')}`);
  const become: StandInKeyring['become'] = now => writeFileSync(join(dir, 'state'), now);
  become(state);
  const begin = (name: string) => `#!/bin/sh
cd '${dir}' || exit 9
printf '%s\\n' "${name} $*" >> args
state=$(cat state)
if [ -z "$DBUS_SESSION_BUS_ADDRESS" ] || [ "$state" = 'no bus' ]; then echo 'Cannot connect' >&2; exit 1; fi
`;
  const busctl = writeProgram(join(dir, 'busctl'), `${begin('busctl')}
[ "$1 $2" = '--user --json=short' ] || { echo "the stand-in for busctl has no $*" >&2; exit 2; }
shift 2
provided=true; [ "$state" != 'no program' ] || provided=false
case "$*" in
  'call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus NameHasOwner s org.freedesktop.secrets')
    echo "{\\"type\\":\\"b\\",\\"data\\":[$provided]}"; exit 0 ;;
  'call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus ListActivatableNames')
    echo '{"type":"as","data":[["org.freedesktop.DBus"]]}'; exit 0 ;;
esac
[ "$state" != hangs ] || exec sleep 60
[ $provided = true ] || { echo 'Call failed: The name is not activatable' >&2; exit 1; }
[ "$state" != 'other answer' ] || { echo 'yes'; exit 0; }
root=/org/freedesktop/secrets
locked=false; [ "$state" != locked ] || locked=true
case "$*" in
  "get-property org.freedesktop.secrets $root org.freedesktop.Secret.Service Collections")
    if [ "$state" = 'no keyring' ]; then echo "{\\"type\\":\\"ao\\",\\"data\\":[\\"$root/collection/session\\"]}"
    else echo "{\\"type\\":\\"ao\\",\\"data\\":[\\"$root/collection/login\\",\\"$root/collection/session\\"]}"; fi ;;
  "call org.freedesktop.secrets $root org.freedesktop.Secret.Service ReadAlias s default")
    if [ "$state" = 'no default' ]; then echo '{"type":"o","data":["/"]}'; else echo "{\\"type\\":\\"o\\",\\"data\\":[\\"$root/collection/login\\"]}"; fi ;;
  "get-property org.freedesktop.secrets $root/collection/login org.freedesktop.Secret.Collection Locked")
    echo "{\\"type\\":\\"b\\",\\"data\\":$locked}" ;;
  "call org.freedesktop.secrets $root org.freedesktop.Secret.Service SearchItems a{ss} 2 service "*)
    item='[]'; [ ! -f "items/$(echo "$9 \${11}" | tr / :)" ] || item="[\\"$root/collection/login/1\\"]"
    if [ $locked = true ]; then echo "{\\"type\\":\\"aoao\\",\\"data\\":[[],$item]}"; else echo "{\\"type\\":\\"aoao\\",\\"data\\":[$item,[]]}"; fi ;;
  *) echo "the stand-in for busctl has no $*" >&2; exit 2 ;;
esac
`);
  const secretTool = writeProgram(join(dir, 'secret-tool'), `${begin('secret-tool')}
[ "$state" != hangs ] || exec sleep 60
[ "$state" != 'no program' ] || { echo 'secret-tool: not provided' >&2; exit 1; }
action=$1; shift
case "$1" in --label=*) [ "$action" = store ] && shift || exit 2 ;; esac
[ "$1 $3 $#" = 'service account 4' ] || { echo "the stand-in for secret-tool has no $*" >&2; exit 2; }
file="items/$(echo "$2 $4" | tr / :)"
case "$action" in
  lookup) [ "$state" = open ] && [ -f "$file" ] || exit 1; cat "$file" ;;
  store)
    # It waits for its input before it says anything, and takes no more than this.
    head -c 8191 > typed; cat typed >> input
    [ "$state" != 'no keyring' ] || { echo 'secret-tool: Object does not exist at path' >&2; exit 1; }
    [ "$state" = open ] || { echo 'secret-tool: Cannot create an item in a locked collection' >&2; exit 1; }
    ${instead === undefined ? 'mv typed "$file"' : `printf %s '${instead}' > "$file"`} ;;
  clear) [ "$state" = open ] && [ -f "$file" ] || exit 1; rm "$file" ;;
  *) echo "the stand-in for secret-tool has no $action" >&2; exit 2 ;;
esac
`);
  return {
    env: state === 'no bus' ? {} : { DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(dir, 'bus')}` },
    place: { busctl, secretTool, socket: join(dir, 'no-socket') },
    become,
    args: () => read('args'),
    input: () => read('input'),
    value: (service, account) => (existsSync(join(dir, file(service, account))) ? read(file(service, account)) : undefined),
    set: (service, account, value) => writeFileSync(join(dir, file(service, account)), value),
    items: () => readdirSync(join(dir, 'items')).map(name => name.replaceAll(':', '/')).sort(),
  };
}
