import { Told } from '../told.ts';
import { credentialCommand, type CredentialKind, type CredentialStore, type Reader, readerOf } from '../credentials/store.ts';
import { visible } from '../visible.ts';
import { SITE } from './types.ts';

/** The token for a site, or undefined when the developer stored none. Read again for each call that needs it. */
export type JiraTokens = Reader<string>;

/** The tokens that the developer stored. */
export const storedJiraTokens = (store: CredentialStore): JiraTokens =>
  readerOf(store, async site => {
    const token = await store.read(JIRA_TOKEN.service, checkedSite(site), JIRA_TOKEN.what(site));
    if (token !== undefined) assertToken(site, token);
    return token;
  });

/** Tokens are stored by the name of their site, and not under the service for secrets of sandboxes. */
export const JIRA_TOKEN: CredentialKind = {
  kind: 'jira-token',
  service: 'wozka-jira',
  names: 'a site of Jira Cloud, such as acme.atlassian.net',
  account: name => (SITE.test(name) ? name : undefined),
  what: site => `Jira token for ${site}`,
  from: typed => typed.trim(),
  check: (site, token) => assertToken(site, token),
};

/** The site as it was given, when it is one of Jira Cloud. Throws otherwise: the token must not go to another place. */
export function checkedSite(site: string): string {
  if (SITE.test(site)) return site;
  throw new Error(`"${visible(site.slice(0, 200))}" is not a Jira site of the form <name>.atlassian.net, so nothing was sent`);
}

/** The scopes the token needs for everything the factory does. */
export const SCOPES = ['read:jira-work', 'read:jira-user', 'write:jira-work'] as const;
const scopes = `the scopes ${SCOPES.slice(0, -1).join(', ')} and ${SCOPES.at(-1)}`;

/** How the developer stores the token for a site, also in the place of another. */
export const jiraTokenCommand = (site: string): string => credentialCommand(JIRA_TOKEN, checkedSite(site));

/** `note` is what the reader of the tokens has to add. */
export function noJiraToken(site: string, note = ''): Told {
  return new Told(`There is no Jira token for ${site}, so nothing was sent.${note} Make an API token with scopes in the settings of your Atlassian account, for Jira, with ${scopes}. Then store it, and paste it when asked: ${jiraTokenCommand(site)}`);
}

/** Jira gives the same answer, 401, for a token it does not know, an old one, and one without the scope of the call. */
export const jiraNotValid = (site: string): string =>
  `The Jira token for ${site} is not valid or has expired, belongs to another email address than the machine configuration names, or lacks one of ${scopes}. Put another in its place: ${jiraTokenCommand(site)}`;

/** Before it is sent anywhere: only characters that can be put into a header, and found again in an answer, as they are. */
function assertToken(site: string, token: string): void {
  if (/^[A-Za-z0-9_=.+\/~-]{8,2000}$/.test(token)) return;
  throw new Error(`The Jira token for ${site} holds characters that no such token has, or is too short, so it was not used. Put another in its place: ${jiraTokenCommand(site)}`);
}

const basic = (email: string, token: string): string => Buffer.from(`${email}:${token}`).toString('base64');

/** The header with which a call signs in. */
export const jiraAuthorization = (email: string, token: string): string => `Basic ${basic(email, token)}`;

/** A text without the token, in either of the forms it is sent in, also as part of an address. For errors: a server can repeat what it got. */
export function withoutJiraToken(text: string, email: string, token: string): string {
  // The longer form first: it could hold the other.
  return [basic(email, token), token].flatMap(form => [form, encodeURIComponent(form)]).reduce((rest, form) => rest.replaceAll(form, '[token]'), text);
}
