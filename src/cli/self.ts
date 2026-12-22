/** This program with its first arguments, to start it again. From source, the program is Bun, and the factory is its first argument. */
export const self = (): string[] => [process.execPath, ...(Bun.main.startsWith('/$bunfs/') ? [] : [...process.execArgv, Bun.main])];
