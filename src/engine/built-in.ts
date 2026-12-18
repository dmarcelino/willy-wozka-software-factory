// The factory's own workflows and commands, by file name, compiled into the program so that they come with its release.
// The defaults come with pieces 14 to 17 of the build plan. Each workflow passes `checkWorkflow`: test/workflow-source.test.ts.
export const BUILT_IN: { workflows: Readonly<Record<string, string>>; commands: Readonly<Record<string, string>> } = {
  workflows: {},
  commands: {},
};
