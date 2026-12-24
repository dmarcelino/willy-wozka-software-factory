/** The agents that a step of a workflow can run: docs/codex.md. The names are the ones of Archon's providers. */
export const AGENTS = ['claude', 'codex'] as const;
export type Agent = (typeof AGENTS)[number];

/** The sign-ins to OpenAI that the machine configuration can name. The developer stores them in sbx. */
export const CODEX_SIGN_INS = ['chatgpt', 'api-key'] as const;
export type CodexSignIn = (typeof CODEX_SIGN_INS)[number];
