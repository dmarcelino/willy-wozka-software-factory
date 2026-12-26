// A program in the place of `/usr/bin/security`, with a keychain in a folder of the test. It keeps what it got as arguments
// apart from what it got on standard input, so that a test can look for a value in either.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, writeProgram } from './helpers.ts';

export interface StandInSecurity {
  program: string;
  /** The arguments of every call, one call a line. */
  args(): string;
  /** What came on standard input, of all calls. */
  input(): string;
  /** The value of an item, or undefined. */
  value(service: string, account: string): string | undefined;
  set(service: string, account: string, value: string): void;
  /** Each item as `<service> <account>`. */
  items(): string[];
}

/** `instead` is stored in the place of each value it is given, and `fails` stores nothing: both end with 0, as `security -i` can. Once there is a file `code`, every other call ends with what is in it. */
export function standInSecurity({ instead, fails = false }: { instead?: string; fails?: boolean } = {}): StandInSecurity {
  const dir = tempDir();
  mkdirSync(join(dir, 'items'));
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
  const file = (service: string, account: string) => join('items', `${service} ${account.replaceAll('/', ':')}`);
  const program = writeProgram(join(dir, 'security'), `#!/bin/sh
printf '%s\\n' "$*" >> '${dir}/args'
if [ "$1" = -i ]; then
  while read -r line; do
    printf '%s\\n' "$line" >> '${dir}/input'
    set -- $line
    [ "$1 $2 $3 $5" = 'add-generic-password -U -s -a' ] || { echo 'security: usage' >&2; continue; }
    value=$8
    case "$7" in -w) ;; -X) value=$(printf %s "$8" | perl -ne 'print pack("H*", $_)') ;; *) echo 'security: usage' >&2; continue ;; esac
    file="${dir}/items/$(echo "$4 $6" | tr / :)"
    ${fails ? ':' : `printf '%s' ${instead === undefined ? '"$value"' : `'${instead}'`} > "$file"`}
  done
  exit 0
fi
case "$1" in
  find-generic-password) [ "$2 $3 $5" = '-g -s -a' ] || exit 2; item="$4 $6" ;;
  delete-generic-password) [ "$2 $4" = '-s -a' ] || exit 2; item="$3 $5" ;;
  *) exit 2 ;;
esac
[ ! -f '${dir}/code' ] || { echo 'security: refused' >&2; exit "$(cat '${dir}/code')"; }
file="${dir}/items/$(echo "$item" | tr / :)"
[ -f "$file" ] || exit 44
if [ "$1" = delete-generic-password ]; then rm "$file"; exit 0; fi
# As the real one: another form for a value that is not plain.
if LC_ALL=C grep -q '[^ -~]' "$file"; then printf 'password: 0x%s  "..."\\n' "$(od -An -v -tx1 "$file" | tr -d ' \\n' | tr a-f A-F)" >&2
else printf 'password: "%s"\\n' "$(cat "$file")" >&2; fi
`);
  return {
    program,
    args: () => read('args'),
    input: () => read('input'),
    value: (service, account) => (existsSync(join(dir, file(service, account))) ? read(file(service, account)) : undefined),
    set: (service, account, value) => writeFileSync(join(dir, file(service, account)), value),
    items: () => readdirSync(join(dir, 'items')).map(name => name.replaceAll(':', '/')).sort(),
  };
}
