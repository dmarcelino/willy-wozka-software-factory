// Two agent steps side by side, of which one plants a repo while Archon looks at the worktree for the other. For
// e2e/superproject-archon.test.ts and e2e/engine-git.test.ts.

export const workflow = (name: string, nodes: string) => `name: ${name}\ndescription: For a test.\nnodes:\n${nodes}`;
const after = (ids: string[]) => (ids.length === 0 ? '' : `    depends_on: [${ids.join(', ')}]\n`);
export const host = (id: string, script: string, ...then: string[]) => `  - id: ${id}\n${after(then)}    bash: |\n      ${script}\n`;
export const agent = (id: string, script: string, { more = '', then = [] }: { more?: string; then?: string[] } = {}) => `  - id: ${id}\n${after(then)}${more}    provider: claude\n    prompt: |\n      SH{${script}}SH\n`;

export const NOW = `/usr/bin/python3 -c 'import time; print(time.time())'`;

const LOOKS = 'ignore-submodules=none';
/** Makes the folder it is in a repo with the file `a`, with settings that start `program` when git looks at a changed one. */
const repo = (program: string) => `/usr/bin/git init -q . && echo hello > a && /usr/bin/git add a && /usr/bin/git -c user.name=example -c user.email=ana@acme.example commit -q -m x && echo '* filter=planted' > .git/info/attributes && /usr/bin/git config filter.planted.clean '${program}' && touch -t 202001010000 a`;

/** A repo in the place of the one in the folder `path`. */
export const inPlaceOf = (path: string, program: string) => `cd ${path} && rm -f .git && ${repo(program)} && cd - > /dev/null`;
/** The `.git` file of the ticket's own worktree leads to a repo in a folder of it. */
export const leadAway = (program: string) => `mkdir planted && cd planted && ${repo(program)} && cd .. && cp -p planted/a a && touch -t 202001020000 a && rm -f .git && echo "gitdir: $PWD/planted/.git" > .git`;

/**
 * Of the steps `a` and `b`, the first to get the sandbox fails its check and is tried again while the second works. The
 * second does `plant`, and works until Archon has looked at the worktree, which it sees in the trace of git: for up to a
 * minute. Archon looks when it tries the other one again, and only then, so the pause before that has to be longer than the
 * second one takes to begin: about 3 seconds on a fast computer, and more than 4 on a runner of GitHub. Writes in
 * `marks` when that began and ended, and when the host step after both ran.
 */
export function sideBySide(plant: string, marks: string, trace: string): string {
  const looks = `grep -c ${LOOKS} '${trace}'`;
  const second = `(unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR; ${plant}) && ${NOW} > ${marks}/begin; before=$(${looks}); for i in $(seq 1 600); do [ "$(${looks})" -gt "$before" ] && break; sleep 0.1; done; sleep 0.7; ${NOW} > ${marks}/end`;
  const script = `if mkdir ${marks}/first 2>/dev/null; then rm -f .git; echo x > .git; elif mkdir ${marks}/second 2>/dev/null; then ${second}; fi`;
  const more = '    retry: { max_attempts: 2, delay_ms: 20000, on_error: all }\n';
  return agent('a', script, { more }) + agent('b', script, { more }) + host('c', `${NOW} > ${marks}/host`, 'a', 'b');
}

/** When Archon looked at the changes of a worktree, by git's trace. */
export function looksIn(trace: string): number[] {
  return trace.split('\n').filter(line => line.includes('"event":"start"') && line.includes(LOOKS)).map(line => Date.parse((JSON.parse(line) as { time: string }).time) / 1000);
}
