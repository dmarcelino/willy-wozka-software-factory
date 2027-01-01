import type { Clone } from '../worktree/clone.ts';
import { refusedIn } from './accepted.ts';
import { environmentsOf, type Finding, judge, type Kind, type WorkflowFile } from './judge.ts';
import { filesIn, LINKED, WORKFLOWS } from './read.ts';
import type { Found } from './said.ts';

// Judges the workflows for one push, right before it is sent: design decisions 3 to 5 of judge-each-push, and docs/github.md,
// "The check at the push". The commit is not on GitHub yet, so the files come from the factory's clone.

/** What the check needs to know of a repo besides its files. */
export interface CiOfRepo {
  /** The kinds that its project accepted, as the machine configuration is now. */
  accepted: ReadonlySet<Kind>;
  /** What `--project` calls its project, for the message. */
  project: string;
  /** Whether a job in this environment waits for a person. Throws when GitHub gives no answer. */
  environmentWaits: (name: string) => Promise<'waits' | 'open' | 'hidden'>;
}

/** A branch on GitHub at the commit that was fetched into the clone. */
interface Fetched {
  name: string;
  commit: string;
}

export interface Push {
  commit: string;
  /** The exact name of the branch it goes to. */
  head: string;
  /** The branch that the pull request goes into. */
  base: Fetched;
  /** The default branch. */
  main: Fetched;
}

const PULL_EVENTS = ['pull_request', 'pull_request_target', 'pull_request_review', 'pull_request_review_comment'];

/** The workflow files of a commit, by the rules for those that are read from GitHub. */
export async function workflowsAt(clone: Clone, commit: string): Promise<WorkflowFile[]> {
  const [above] = await clone.listed(commit, '.github');
  if (above?.type === 'symlink') return [LINKED];
  return await filesIn(await clone.folder(commit, WORKFLOWS), sha => clone.textOf(sha));
}

/**
 * What the CI of the repo would give away with this push, of the kinds that the project did not accept. Undefined when that is
 * nothing. For `pull_request` GitHub takes the files of the merge of both branches, so those of each are judged, and for
 * `pull_request_target` those of the default branch.
 */
export async function refusedAtPush(clone: Clone, { commit, head, base, main }: Push, { accepted, environmentWaits }: CiOfRepo): Promise<Found | undefined> {
  const known = { base: base.name, defaultBranch: main.name, head, repo: clone.repo.slice(clone.repo.indexOf('/') + 1) };
  const sets: { files: WorkflowFile[]; events?: readonly string[] }[] = [{ files: await workflowsAt(clone, commit) }, { files: await workflowsAt(clone, base.commit), events: PULL_EVENTS }];
  if (main.name !== base.name) sets.push({ files: await workflowsAt(clone, main.commit), events: ['pull_request_target'] });
  const judged = (reviewed: ReadonlySet<string>) => refusedIn(joined(sets.flatMap(({ files, events }) => judge(files, { ...known, reviewed, events }))), accepted);

  let findings = judged(new Set());
  const hidden: string[] = [];
  if (findings.length > 0) {
    const reviewed = new Set<string>();
    for (const name of environmentsOf(sets.flatMap(({ files }) => files))) {
      const found = await environmentWaits(name);
      if (found === 'waits') reviewed.add(name.toLowerCase());
      if (found === 'hidden') hidden.push(name);
    }
    if (reviewed.size > 0) findings = judged(reviewed);
  }
  return findings.length === 0 ? undefined : { findings, hidden };
}

/** Each job once, with all that it gets in one of the files of its name. */
function joined(findings: readonly Finding[]): Finding[] {
  const found = new Map<string, Finding>();
  for (const finding of findings) {
    const key = JSON.stringify([finding.file, 'job' in finding ? finding.job : null]);
    const before = found.get(key);
    if (before === undefined) found.set(key, finding);
    else if ('job' in before && 'job' in finding) {
      found.set(key, { ...before, why: before.why === 'none' ? before.why : finding.why, gets: [...before.gets, ...finding.gets.filter(({ kind }) => !before.gets.some(its => its.kind === kind))] });
    }
  }
  return [...found.values()];
}
