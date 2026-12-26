import { type MachineConfig, projectAt } from '../config/machine.ts';
import { visibleName } from '../visible.ts';
import type { Finding } from './judge.ts';
import type { Look } from './read.ts';

// What `wozka watch`, `wozka config` and `wozka requests` say of a repo's CI: design decision 6 of gate-ci-secrets.

type Found = Pick<Look, 'findings' | 'hidden'>;

const listed = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);
const jobs = (names: readonly string[]): string => `the job${names.length === 1 ? '' : 's'} ${listed(names.map(visibleName))}`;

/** The jobs by file, and why the condition or the environment of some of them is no gate. */
function where({ findings, hidden }: Found): string {
  const files = new Map<string, Extract<Finding, { job: string }>[]>();
  const lines: string[] = [];
  for (const finding of findings) {
    if ('problem' in finding) lines.push(`${visibleName(finding.file)} could not be judged: ${finding.problem}.`);
    else files.set(finding.file, [...(files.get(finding.file) ?? []), finding]);
  }
  const named = [...files].map(([file, found]) => {
    const said = [`In ${visibleName(file)}: ${jobs(found.map(({ job }) => job))}.`];
    const why = (which: 'stays' | 'unclear') => found.filter(finding => finding.why === which).map(({ job }) => job);
    const [stays, unclear] = [why('stays'), why('unclear')];
    if (stays.length > 0) said.push(`The condition of ${listed(stays.map(visibleName))} is still true after the next push.`);
    if (unclear.length > 0) said.push(`Whether ${listed(unclear.map(visibleName))} ${unclear.length === 1 ? 'runs' : 'run'} could not be judged from ${unclear.length === 1 ? 'its condition' : 'their conditions'}.`);
    return said.join(' ');
  });
  const open = [...new Map(findings.flatMap(finding => ('job' in finding && finding.environment !== undefined ? [[finding.environment.toLowerCase(), finding.environment] as const] : []))).values()];
  const isHidden = (name: string) => hidden.some(other => other.toLowerCase() === name.toLowerCase());
  const environments = open.map(name =>
    isHidden(name) ? `GitHub shows no environment ${visibleName(name)}: it is not there, or the token needs "Read-only" for Actions to see it.` : `The environment ${visibleName(name)} has no required reviewers.`);
  return [...named, ...lines, ...environments].join(' ');
}

/** Whether a job is known to run, and not only possibly. */
const isCertain = ({ findings }: Found): boolean => findings.some(finding => 'job' in finding && finding.why !== 'unclear');

const waysOut = (project: string): string => `Add a gate to these jobs (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_secrets accepted --project ${project}`;

/** `project`: one of its repos, by which `--project` means it. */
export const refusedLine = (repo: string, found: Found, project: string): string =>
  `No run starts in ${repo}: its CI ${isCertain(found) ? 'would' : 'may'} give secrets to code that an agent wrote, before anybody read it. ${where(found)} ${waysOut(project)}`;

export const acceptedLine = (repo: string, found: Found): string => `${repo}: you accepted that its CI ${isCertain(found) ? 'gives' : 'may give'} secrets to code nobody read. ${where(found)}`;

export const othersLine = (repo: string, others: readonly string[]): string =>
  `${repo}: which secrets ${listed(others.map(visibleName))} gives to code that nobody read cannot be seen from here. Look at the settings of that CI system (docs/github.md, "Secrets in CI").`;

/** What a command says of a repo that a change adds. */
export function addedLines(config: MachineConfig, repo: string, found: Look): string[] {
  const line =
    found.findings.length === 0 ? `${repo}: the check found no job in its CI that gives secrets to code that nobody read.`
      : projectAt(config, repo)?.ciSecrets === 'accepted' ? acceptedLine(repo, found) : refusedLine(repo, found, projectNameOf(config, repo));
  return [line, ...(found.others.length > 0 ? [othersLine(repo, found.others)] : [])];
}

/** The same of a submodule that tickets only read: nothing is pushed there, so there is nothing to add or to accept. */
export const onlyReadLine = (repo: string, superproject: string, found: Look): string =>
  found.findings.length === 0
    ? `${repo}: the check found no job in its CI that gives secrets to code that nobody read.`
    : `${repo}: its CI ${isCertain(found) ? 'would' : 'may'} give secrets to code that nobody read. ${where(found)} That keeps no run from starting: tickets of ${superproject} only read this repo, because it is public and ${superproject} is not.`;

/** The repo that names a project for `--project`: the repo itself, and for a submodule the one that lists it. */
export function projectNameOf(config: Pick<MachineConfig, 'projects'>, repo: string): string {
  const project = projectAt(config, repo);
  return project === undefined || project.repos.some(own => own.toLowerCase() === repo.toLowerCase()) ? repo : project.repos[0]!;
}
