// The files by which a CI system decides what it runs: design decision 7 of gate-ci-secrets. One list, for what the factory
// never commits (src/worktree/commit.ts) and for what `wozka watch` names (src/ci/read.ts). docs/worktrees.md has the same.

export interface CiSystem {
  name: string;
  /** From the root of the repo. A folder ends with `/`. */
  files: readonly string[];
}

export const GITHUB_ACTIONS: CiSystem = { name: 'GitHub Actions', files: ['.github/workflows/', '.github/actions/'] };

/** The systems whose secrets the factory cannot see. */
export const OTHER_CI: readonly CiSystem[] = [
  { name: 'GitLab CI', files: ['.gitlab-ci.yml', '.gitlab/ci/'] },
  { name: 'CircleCI', files: ['.circleci/'] },
  { name: 'Azure Pipelines', files: ['azure-pipelines.yml', 'azure-pipelines.yaml', '.azure-pipelines/'] },
  { name: 'Jenkins', files: ['Jenkinsfile'] },
  { name: 'Travis CI', files: ['.travis.yml'] },
  { name: 'AppVeyor', files: ['appveyor.yml', '.appveyor.yml'] },
  { name: 'Cirrus CI', files: ['.cirrus.yml', '.cirrus.star'] },
  { name: 'Bitbucket Pipelines', files: ['bitbucket-pipelines.yml'] },
  { name: 'Buildkite', files: ['.buildkite/', 'buildkite.yml', 'buildkite.yaml', 'buildkite.json', 'buildkite/pipeline.yml', 'buildkite/pipeline.yaml', 'buildkite/pipeline.json'] },
  { name: 'Drone', files: ['.drone.yml', '.drone.star', '.drone.jsonnet'] },
  { name: 'Woodpecker', files: ['.woodpecker/', '.woodpecker.yaml', '.woodpecker.yml'] },
  { name: 'Semaphore', files: ['.semaphore/'] },
  { name: 'TeamCity', files: ['.teamcity/'] },
  { name: 'AWS CodeBuild', files: ['buildspec.yml'] },
  { name: 'Google Cloud Build', files: ['cloudbuild.yaml', 'cloudbuild.yml', 'cloudbuild.json'] },
];

const ALL = [GITHUB_ACTIONS, ...OTHER_CI].flatMap(({ files }) => files.map(file => file.toLowerCase()));

/**
 * Whether a changed file decides what CI runs. In any spelling, because macOS and some CI systems see no difference. Also a
 * name that is a folder above such a file: git names it only when something else, such as a link, is in the folder's place.
 */
export function decidesCi(name: string): boolean {
  const given = name.toLowerCase();
  return ALL.some(file => given === file.replace(/\/$/, '') || file.startsWith(`${given}/`) || (file.endsWith('/') && given.startsWith(file)));
}
