import { existsSync } from 'node:fs';
import { readMachineConfig } from '../config/machine.ts';
import type { Layout } from '../layout.ts';
import { Jira } from './api.ts';
import { credentialStore } from '../credentials/store.ts';
import { storedJiraTokens } from './token.ts';

/** What a client of Jira needs from the options of a step or a command. */
export interface JiraOptions {
  layout: Pick<Layout, 'config' | 'credentials'>;
  signal?: AbortSignal | undefined;
  /** Only tests take another place for the token than the credential store. */
  jiraTokens?: ((site: string) => Promise<string | undefined>) | undefined;
  /** Only tests take another server for Jira. */
  jiraAddress?: string | undefined;
}

/**
 * The client of Jira for a site. Which account it is comes from the machine configuration, read again at each call, and
 * its token from the credential store. A site that the configuration no longer names gets no call.
 */
export function jiraFor({ layout, signal, jiraTokens = storedJiraTokens(credentialStore(layout)), jiraAddress }: JiraOptions, site: string): Jira {
  const account = existsSync(layout.config) ? readMachineConfig(layout.config).jira[site.toLowerCase()] : undefined;
  if (account === undefined) throw new Error(`The machine configuration ${layout.config} names no account for ${site}, so nothing was asked of Jira. Add the site under \`jira\` with the \`email\` of your account: docs/jira.md.`);
  return new Jira({ site: site.toLowerCase(), email: account.email, tokens: jiraTokens, signal, address: jiraAddress });
}
