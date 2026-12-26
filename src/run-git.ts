import { mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { exec, type ExecResult, SYSTEM_PATH } from './exec.ts';
import { gitEnvironment, programsOfGit, SYSTEM_GIT } from './git.ts';
import type { Layout } from './layout.ts';
import type { Store } from './state/store.ts';
import type { Ref } from './state/tickets.ts';
import { worktreesOf } from './state/worktrees.ts';
import { Clone } from './worktree/clone.ts';

// The git that Archon and the host steps of a workflow find during a run: docs/worktrees.md, "The git of a run".

/** A folder in which the git of a run may be called, by its full path, and what it is told there. */
export interface RunRepo {
  folder: string;
  /** Where the git data is, from the factory's records. Without it, there is no repo in the folder, whatever is in it. */
  data?: string | undefined;
  /** The folder with the files. Not for a bare repo. */
  worktree?: string | undefined;
}

const NO_REPO = '-';

/**
 * It looks at no `.git` file or folder, so it does not matter what is in one, or when an agent changed it. Before the last
 * line it starts only `pwd`: it runs many times in a run, and git itself is not started for a call it refuses.
 */
const PROGRAM = `#!/bin/sh -p
# Written by the factory for one run. The folders it may be called in are in the file \`repos\`, three lines for each: the
# folder, its git data, and its worktree.
unset CDPATH IFS
set -f
own=\${0%/*}/..

# It does not show the arguments, because the address of a repo can hold a token. Those of init say which folder is meant.
refuse() {
  printf 'fatal: the git of a run works only on the repos of its ticket. It was refused in %s: git %s\\n' "$here" "$said" >&2
  exit 128
}

said=''
cd -P . 2>/dev/null
here=$PWD command='' first='' next='' data=\${GIT_DIR-} tree=\${GIT_WORK_TREE-}
for arg do
  if [ -n "$next" ]; then
    case $next in
      folder)
        case $arg in '' | /*) ;; *) arg=./$arg ;; esac
        [ -z "$arg" ] || here=$({ cd -P -- "$here" && cd -P -- "$arg" && pwd -P; } 2>/dev/null) || {
          printf "fatal: cannot change to '%s'\\n" "$arg" >&2
          exit 128
        } ;;
      data) data=\${arg:-none} ;;
      tree) tree=\${arg:-none} ;;
    esac
    next=''
  elif [ -z "$command" ]; then
    case $arg in
      -C) next=folder ;;
      --git-dir) next=data ;;
      --git-dir=*) data=\${arg#*=} data=\${data:-none} ;;
      --work-tree) next=tree ;;
      --work-tree=*) tree=\${arg#*=} tree=\${tree:-none} ;;
      --exec-path=*) said=--exec-path; refuse ;;
      -c | --namespace | --config-env | --attr-source | --super-prefix) next=value ;;
      -*) ;;
      *) command=$arg said=$arg ;;
    esac
  else
    [ "$command" != init ] || said="$said $arg"
    # Git takes the beginning of an option for the whole.
    case \${arg%%=*} in
      --) break ;;
      --rec | --recu | --recur | --recurs | --recurse | --recurse-*) refuse ;;
    esac
    [ -n "$first" ] || first=$arg
  fi
done

# A shell keeps the letters of a folder as they were typed. On a disk for which LIBS is libs, only the system knows its name.
here=$(cd -P -- "$here" && /bin/pwd -P) || exit 128

# They make another repo, or take one as an argument.
case $command in
  init | init-db | clone | for-each-repo | upload-pack | upload-archive | receive-pack) refuse ;;
  # Git starts the second itself, in gc.
  worktree) [ "$first" = list ] || { [ "$first" = prune ] && [ "\${GIT_EXEC_PATH-}" = "$own/programs" ]; } || refuse ;;
esac
case $data in '' | /*) ;; *) refuse ;; esac

found='' found_data='' found_tree=''
while IFS= read -r folder && IFS= read -r its_data && IFS= read -r its_tree; do
  # The repo that the call names, or the git that started this one. Archon names the clone, from the folder it is started in.
  if [ -n "$data" ]; then
    [ "$data" != "$its_data" ] || { found=$folder found_data=$its_data found_tree=$its_tree; }
    continue
  fi
  case $here/ in
    "$folder"/*) [ \${#folder} -le \${#found} ] || { found=$folder found_data=$its_data found_tree=$its_tree; } ;;
  esac
done < "$own/repos"
[ -n "$found" ] || refuse
# Git tells a git that it starts itself \`.\`.
[ "$tree" != . ] || [ "$here" != "$found_tree" ] || tree=$found_tree
[ -z "$tree" ] || [ "$tree" = "$found_tree" ] || refuse
[ -z "\${GIT_COMMON_DIR-}" ] || refuse

unset GIT_WORK_TREE
[ "$found_data" != ${NO_REPO} ] || found_data=/dev/null
export GIT_DIR="$found_data" GIT_EXEC_PATH="$own/programs"
[ -z "$found_tree" ] || export GIT_WORK_TREE="$found_tree"
exec ${SYSTEM_GIT} -c protocol.file.allow=never "$@"
`;

/** The worktrees of a ticket and the clones of their repos, as the factory made them. */
export function reposOf({ layout, store }: { layout: Pick<Layout, 'worktrees' | 'repos' | 'credentials'>; store: Store }, ticket: Ref): RunRepo[] {
  return worktreesOf(store, ticket).flatMap(known => {
    const folder = join(layout.worktrees, known.folder);
    const clone = Clone.reader(layout, known.repo);
    const data = clone.worktreeData(folder);
    if (data === undefined) throw new Error(`Git has no data on the worktree ${folder}`);
    return [{ folder, data, worktree: folder }, { folder: clone.dir, data: clone.dir }];
  });
}

/**
 * Writes the git of a run into `place`, a new folder that no sandbox gets, and returns the folder to put first on the PATH.
 * With it go git's own programs without its `git`: git starts itself for a repo in a folder of the worktree, and finds that
 * one before anything on the PATH.
 */
export async function writeRunGit(place: string, repos: readonly RunRepo[]): Promise<string> {
  const lines = repos.flatMap(({ folder, data, worktree }) => [realpathSync.native(folder), data === undefined ? NO_REPO : realpathSync.native(data), worktree === undefined ? '' : realpathSync.native(worktree)]);
  const broken = lines.find(line => /[\n\r]/.test(line));
  if (broken !== undefined) throw new Error(`The factory cannot work in a folder with a line break in its name: ${JSON.stringify(dirname(broken))}`);
  if (place.includes(delimiter)) throw new Error(`The factory cannot work in a folder with a colon in its name: ${JSON.stringify(place)}`);
  const [bin, programs] = [join(place, 'bin'), join(place, 'programs')];
  for (const folder of [bin, programs]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const from = await programsOfGit();
  for (const name of readdirSync(from)) if (name !== 'git') symlinkSync(join(from, name), join(programs, name));
  writeFileSync(join(place, 'repos'), `${lines.join('\n')}\n`, { mode: 0o600 });
  writeFileSync(join(bin, 'git'), PROGRAM, { mode: 0o700 });
  return bin;
}

/** Calls git by its name, as Archon does in a run. `bin` is what `writeRunGit` returned. For the smoke test. */
export function callRunGit(bin: string, folder: string, args: readonly string[]): Promise<ExecResult> {
  const env = { PATH: `${bin}${delimiter}${SYSTEM_PATH}`, HOME: dirname(folder), ...gitEnvironment() };
  return exec('/usr/bin/env', ['git', ...args], { cwd: folder, env, timeoutMs: 30_000 });
}
