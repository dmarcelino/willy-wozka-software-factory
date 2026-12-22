/**
 * An error whose whole text the factory wrote, for the developer. Only names from the machine configuration, from the
 * state store or from the call itself are in it, never what GitHub, Jira, git or a repo said. So a session on the
 * developer's machine may read it too: `safeMessage` in `src/control/errors.ts`.
 */
export class Told extends Error {}
