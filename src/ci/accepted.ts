import { type MachineConfig, type Project, projectAt } from '../config/machine.ts';
import { type Finding, type Kind, KINDS, kindsOf } from './judge.ts';

// What the developer accepted of a repo's CI, by kind: design decision 6 of judge-each-push, and docs/configuration.md,
// "Secrets in CI". One key covers one kind, for all repos of its project.

/** The key of a project that accepts each kind. */
export const KEY_OF: Readonly<Record<Kind, 'ci_secrets' | 'ci_rights' | 'ci_runners'>> = { secrets: 'ci_secrets', rights: 'ci_rights', runner: 'ci_runners' };

const isIn = ({ ciSecrets, ciRights, ciRunners }: Project, kind: Kind): boolean => ({ secrets: ciSecrets, rights: ciRights, runner: ciRunners })[kind] === 'accepted';

/** The kinds that the project of a repo accepted. None for a repo that is in no project. */
export function acceptedIn(config: Pick<MachineConfig, 'projects'>, repo: string): ReadonlySet<Kind> {
  const project = projectAt(config, repo);
  return new Set(project === undefined ? [] : KINDS.filter(kind => isIn(project, kind)));
}

/** Whether what cannot be told is accepted too: it can be any kind. */
export const isAllAccepted = (accepted: ReadonlySet<Kind>): boolean => KINDS.every(kind => accepted.has(kind));

/** The findings with only the kinds that `counts` names. A file that cannot be judged stays while one of them counts. */
export function findingsOf(findings: readonly Finding[], counts: (kind: Kind) => boolean): Finding[] {
  return findings.flatMap((finding): Finding[] => {
    if (!kindsOf(finding).some(counts)) return [];
    return ['job' in finding ? { ...finding, gets: finding.gets.filter(({ kind }) => counts(kind)) } : finding];
  });
}

/** What keeps a run from starting, and a push from being sent. */
export const refusedIn = (findings: readonly Finding[], accepted: ReadonlySet<Kind>): Finding[] => findingsOf(findings, kind => !accepted.has(kind));
