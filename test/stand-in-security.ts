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

/** `instead` is stored in the place of each value it is given, and `fails` stores nothing: both end with 0, as `security -i` can. */
export function standInSecurity({ instead, fails = false }: { instead?: string; fails?: boolean } = {}): StandInSecurity {
  const dir = tempDir();
  mkdirSync(join(dir, 'items'));
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
  const program = writeProgram(join(dir, 'security'), `#!/bin/sh
printf '%s\\n' "$*" >> '${dir}/args'
if [ "$1" = -i ]; then
  while read -r line; do
    printf '%s\\n' "$line" >> '${dir}/input'
    set -- $line
    [ "$1 $2 $3 $5 $7" = 'add-generic-password -U -s -a -w' ] || { echo 'security: usage' >&2; continue; }
    ${fails ? ':' : `printf '%s' ${instead === undefined ? '"$8"' : `'${instead}'`} > '${dir}/items/'"$4 $6"`}
  done
  exit 0
fi
[ "$1 $2 $3 $5" = 'find-generic-password -g -s -a' ] || exit 2
[ -f '${dir}/items/'"$4 $6" ] || exit 44
printf 'password: "%s"\\n' "$(cat '${dir}/items/'"$4 $6")" >&2
`);
  return {
    program,
    args: () => read('args'),
    input: () => read('input'),
    value: (service, account) => (existsSync(join(dir, 'items', `${service} ${account}`)) ? read(`items/${service} ${account}`) : undefined),
    set: (service, account, value) => writeFileSync(join(dir, 'items', `${service} ${account}`), value),
    items: () => readdirSync(join(dir, 'items')).sort(),
  };
}
