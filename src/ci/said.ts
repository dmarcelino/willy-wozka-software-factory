import type { MachineConfig } from '../config/machine.ts';
import { projectAt } from '../config/machine.ts';
import { visibleName } from '../visible.ts';
import { acceptedIn, findingsOf, isAllAccepted, KEY_OF, refusedIn } from './accepted.ts';
import { type Finding, type Gets, type Kind, KINDS, kindsOf } from './judge.ts';
import type { Look } from './read.ts';

// What `wozka watch`, `wozka config`, `wozka requests` and the step that pushes say of a repo's CI: design decision 6 of
// gate-ci-secrets, and 6 of judge-each-push. A line for a run and one for a push are built from the same parts.

export type Found = Pick<Look, 'findings' | 'hidden'>;
type OfJob = Extract<Finding, { job: string }>;

/** The block that gives the token of a job the right to read the code, and nothing else. docs/github.md shows it. */
export const READ_ONLY = 'permissions: { contents: read }';

const GETS: Readonly<Record<Kind, string>> = { secrets: 'secrets', rights: 'a token that can write', runner: "a runner of the repo's own" };
const ANY = `${GETS.secrets}, ${GETS.rights} or ${GETS.runner}`;

const listed = (names: readonly string[], last = 'and'): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${last} ${names.at(-1)!}`);
const shown = (names: readonly string[]): string => listed(names.map(visibleName));
const jobs = (names: readonly string[]): string => `the job${names.length === 1 ? '' : 's'} ${shown(names)}`;
const unique = (all: readonly string[]): string[] => [...new Set(all)];

/** What jobs get of one kind, with `names` as the jobs for which it is the same. */
function said(gets: Gets, names: readonly string[]): string {
  const one = names.length === 1;
  const their = jobs(names);
  if (gets.kind === 'secrets') return `${their} get${one ? 's' : ''} secrets`;
  if (gets.kind === 'rights') {
    if (gets.unsure === 'unstated') return `${their} state${one ? 's' : ''} no rights, and neither does ${one ? 'its' : 'their'} workflow`;
    if (gets.unsure === 'unread') return `the rights of ${their} could not be read${gets.scopes.length === 0 ? '' : ` (${shown(gets.scopes)})`}`;
    return `${their} get${one ? 's' : ''} a token that can write (${shown(gets.scopes)})`;
  }
  const runners = gets.runners.map(({ labels, own, called }) => {
    const where = called === undefined ? '' : called.job === undefined ? ` of ${visibleName(called.file)}` : ` in the job ${visibleName(called.job)} of ${visibleName(called.file)}`;
    return { own, text: labels === undefined ? `one${where} that could not be read` : `${labels.map(visibleName).join(', ')}${where}` };
  });
  return `${their} ${gets.runners.some(({ own }) => own) ? `run${one ? 's' : ''}` : 'may run'} on ${GETS.runner} (${unique(runners.map(({ text }) => text)).join('; ')})`;
}

/** The jobs by file with what each gets, and why the condition or the environment of some of them is no gate. */
function where({ findings, hidden }: Found): string {
  const files = new Map<string, OfJob[]>();
  const lines: string[] = [];
  for (const finding of findings) {
    if ('problem' in finding) lines.push(`${visibleName(finding.file)} could not be judged: ${finding.problem}.`);
    else files.set(finding.file, [...(files.get(finding.file) ?? []), finding]);
  }
  const named = [...files].map(([file, found]) => {
    const parts = KINDS.flatMap(kind => {
      // The jobs of which the same is to be said, in one part.
      const same = new Map<string, { gets: Gets; names: string[] }>();
      for (const { job, gets } of found) {
        for (const its of gets.filter(one => one.kind === kind)) {
          const key = JSON.stringify(its);
          same.set(key, { gets: its, names: [...(same.get(key)?.names ?? []), job] });
        }
      }
      return [...same.values()].map(({ gets, names }) => said(gets, names));
    });
    const lines = [`In ${visibleName(file)}: ${parts.join('; ')}.`];
    const why = (which: 'stays' | 'unclear') => found.filter(finding => finding.why === which).map(({ job }) => job);
    const [stays, unclear] = [why('stays'), why('unclear')];
    if (stays.length > 0) lines.push(`The condition of ${shown(stays)} is still true after the next push.`);
    if (unclear.length > 0) lines.push(`Whether ${shown(unclear)} ${unclear.length === 1 ? 'runs' : 'run'} could not be judged from ${unclear.length === 1 ? 'its condition' : 'their conditions'}.`);
    return lines.join(' ');
  });
  const open = [...new Map(findings.flatMap(finding => ('job' in finding && finding.environment !== undefined ? [[finding.environment.toLowerCase(), finding.environment] as const] : []))).values()];
  const isHidden = (name: string) => hidden.some(other => other.toLowerCase() === name.toLowerCase());
  const environments = open.map(name =>
    isHidden(name) ? `GitHub shows no environment ${visibleName(name)}: it is not there, or the token needs "Read-only" for Actions to see it.` : `The environment ${visibleName(name)} has no required reviewers.`);
  return [...named, ...lines, ...environments].join(' ');
}

/** Whether a job certainly gets this, and not only possibly. */
const isCertain = (gets: Gets): boolean => gets.kind === 'secrets' || (gets.kind === 'rights' ? gets.unsure === undefined : gets.runners.some(({ own }) => own));

/** What the CI gives, such as `would give secrets, and may give a token that can write,`. */
function gives({ findings }: Found, [sure, unsure]: readonly [string, string]): string {
  const found = KINDS.filter(kind => findings.some(finding => kindsOf(finding).includes(kind)));
  const certain = found.filter(kind => findings.some(finding => 'job' in finding && finding.why !== 'unclear' && finding.gets.some(gets => gets.kind === kind && isCertain(gets))));
  const rest = found.filter(kind => !certain.includes(kind));
  const names = (kinds: readonly Kind[]) => listed(kinds.map(kind => GETS[kind]));
  if (rest.length === 0) return `${sure} ${names(certain)}`;
  return certain.length === 0 ? `${unsure} ${names(rest)}` : `${sure} ${names(certain)}, and ${unsure} ${names(rest)},`;
}

/** What to do about these findings. `project`: one of its repos, by which `--project` means it. */
function waysOut({ findings }: Found, project: string): string {
  const ofJobs = findings.filter((finding): finding is OfJob => 'job' in finding);
  const files = unique(findings.flatMap(finding => ('problem' in finding ? [finding.file] : [])));
  const rights = ofJobs.filter(({ gets }) => gets.some(({ kind }) => kind === 'rights'));
  const onlyRights = ofJobs.every(({ gets }) => gets.every(({ kind }) => kind === 'rights'));
  const gate = `${ofJobs.length === 1 ? 'a gate to the job' : 'a gate to these jobs'} (docs/github.md, "Secrets in CI")`;
  // One that states rights which are more has to lose them, for which a second block is no help.
  const isStated = rights.some(({ gets }) => gets.some(its => its.kind === 'rights' && its.unsure !== 'unstated'));
  const block = `\`${READ_ONLY}\` ${isStated ? `in the place of ${rights.length === 1 ? 'its' : 'their'} rights in` : 'to'} ${shown(unique(rights.map(({ file }) => file)))}`;
  const keys = KINDS.filter(kind => findings.some(finding => kindsOf(finding).includes(kind))).map(kind => `wozka config set ${KEY_OF[kind]} accepted --project ${project}`);
  const ways = [
    ...(files.length > 0 ? [`make ${shown(files)} a workflow that can be judged`] : []),
    ...(ofJobs.length > 0 ? [onlyRights ? `add ${block}, or ${gate}` : `add ${gate}${rights.length > 0 ? `, where ${block} is enough for the rights alone` : ''}`] : []),
  ].join(', and ');
  return `${ways[0]!.toUpperCase()}${ways.slice(1)}, or accept the risk with: ${keys.join(' and ')}`;
}

/** What is wrong with the CI for a push, with the ways out. `findings` are those that are not accepted. */
export const refusal = (found: Found, project: string): string =>
  `its CI ${gives(found, ['would give', 'may give'])} to code that an agent wrote, before anybody read it. ${where(found)} ${waysOut(found, project)}`;

/** The same in a few words, for a text on GitHub: what the CI gives, and the jobs by file. A file that cannot be judged has no job. */
export const inShort = (found: Found): { gives: string; jobs: { file: string; job?: string | undefined }[] } => ({
  gives: gives(found, ['would give', 'may give']).replace(/,$/, ''),
  jobs: found.findings.map(finding => ({ file: finding.file, ...('job' in finding && { job: finding.job }) })),
});

const of = (found: Found, findings: Finding[]): Found => ({ hidden: found.hidden, findings });

/** What is said of a repo in which no run starts. `found` holds only what is not accepted. */
export const refusedLine = (repo: string, found: Found, project: string): string => `No run starts in ${repo}: ${refusal(found, project)}`;

export const acceptedLine = (repo: string, found: Found): string => `${repo}: you accepted that its CI ${gives(found, ['gives', 'may give'])} to code nobody read. ${where(found)}`;

/** The lines on a repo's findings: what refuses it, and what the developer accepted. */
export function findingLines(config: Pick<MachineConfig, 'projects'>, repo: string, found: Found): { refused?: string; accepted?: string } {
  const accepted = acceptedIn(config, repo);
  const refused = refusedIn(found.findings, accepted);
  // A file that cannot be judged is named once: as accepted only when it refuses nothing.
  const passed = findingsOf(found.findings, kind => accepted.has(kind)).filter(finding => 'job' in finding || isAllAccepted(accepted));
  return {
    ...(refused.length > 0 && { refused: refusedLine(repo, of(found, refused), projectNameOf(config, repo)) }),
    ...(passed.length > 0 && { accepted: acceptedLine(repo, of(found, passed)) }),
  };
}

/** That nothing was found, which is no promise: docs/github.md, "What the check does not see". */
export const nothingFound = (repo: string): string => `${repo}: the check found no job in its CI that gives ${ANY} to code that nobody read.`;

export const othersLine = (repo: string, others: readonly string[]): string =>
  `${repo}: which secrets ${shown(others)} gives to code that nobody read cannot be seen from here. Look at the settings of that CI system (docs/github.md, "Secrets in CI").`;

/** What a command says of a repo that a change adds. */
export function addedLines(config: MachineConfig, repo: string, found: Look): string[] {
  const { refused, accepted } = findingLines(config, repo, found);
  const lines = [refused, accepted].filter(line => line !== undefined);
  return [...(lines.length > 0 ? lines : [nothingFound(repo)]), ...(found.others.length > 0 ? [othersLine(repo, found.others)] : [])];
}

/** The same of a submodule that tickets only read: nothing is pushed there, so there is nothing to add or to accept. */
export const onlyReadLine = (repo: string, superproject: string, found: Look): string =>
  found.findings.length === 0
    ? nothingFound(repo)
    : `${repo}: its CI ${gives(found, ['would give', 'may give'])} to code that nobody read. ${where(found)} That keeps no run from starting: tickets of ${superproject} only read this repo, because it is public and ${superproject} is not.`;

/** The repo that names a project for `--project`: the repo itself, and for a submodule the one that lists it. */
export function projectNameOf(config: Pick<MachineConfig, 'projects'>, repo: string): string {
  const project = projectAt(config, repo);
  return project === undefined || project.repos.some(own => own.toLowerCase() === repo.toLowerCase()) ? repo : project.repos[0]!;
}
