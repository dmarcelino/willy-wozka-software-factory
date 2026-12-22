import { Told } from '../told.ts';
import { addCommand, readKeychain } from '../keychain.ts';
import { visible } from '../visible.ts';
import { SITE } from './types.ts';

/** Under this service the tokens are in the keychain, by the name of their site. Not under the one for secrets of sandboxes. */
const SERVICE = 'wozka-jira';

/** The token for a site, or undefined when the developer stored none. Read again for each call that needs it. */
export type JiraTokens = (site: string) => Promise<string | undefined>;

/** The tokens in the keychain of macOS. Only tests take another program. */
export function keychainJiraTokens(program?: string): JiraTokens {
  return async site => {
    const token = await readKeychain(SERVICE, checkedSite(site), `Jira token for ${site}`, program);
    if (token !== undefined) assertToken(site, token);
    return token;
  };
}

/** The site as it was given, when it is one of Jira Cloud. Throws otherwise: the token must not go to another place. */
export function checkedSite(site: string): string {
  if (SITE.test(site)) return site;
  throw new Error(`"${visible(site.slice(0, 200))}" is not a Jira site of the form <name>.atlassian.net, so nothing was sent`);
}

/** The scopes the token needs for everything the factory does. */
export const SCOPES = ['read:jira-work', 'read:jira-user', 'write:jira-work'] as const;
const scopes = `the scopes ${SCOPES.slice(0, -1).join(', ')} and ${SCOPES.at(-1)}`;

/** How the developer adds the token for a site. */
export const jiraTokenCommand = (site: string): string => addCommand(SERVICE, checkedSite(site));

/** The same for one that is there already. `-w` has to stay at the end: it takes what follows for the token. */
export const replaceJiraCommand = (site: string): string => jiraTokenCommand(site).replace(/ -w$/, ' -U -w');

export function noJiraToken(site: string): Told {
  return new Told(`There is no Jira token for ${site}, so nothing was sent. Make an API token with scopes in the settings of your Atlassian account, for Jira, with ${scopes}. Then add it, and paste it when asked: ${jiraTokenCommand(site)}`);
}

/** Jira gives the same answer, 401, for a token it does not know, an old one, and one without the scope of the call. */
export const jiraNotValid = (site: string): string =>
  `The Jira token for ${site} is not valid or has expired, belongs to another email address than the machine configuration names, or lacks one of ${scopes}. Put another in its place: ${replaceJiraCommand(site)}`;

/** Before it is sent anywhere: only characters that can be put into a header, and found again in an answer, as they are. */
function assertToken(site: string, token: string): void {
  if (/^[A-Za-z0-9_=.+\/~-]{8,2000}$/.test(token)) return;
  throw new Error(`The Jira token for ${site} holds characters that no such token has, or is too short, so it was not used. Put another in its place: ${replaceJiraCommand(site)}`);
}

const basic = (email: string, token: string): string => Buffer.from(`${email}:${token}`).toString('base64');

/** The header with which a call signs in. */
export const jiraAuthorization = (email: string, token: string): string => `Basic ${basic(email, token)}`;

/** A text without the token, in either of the forms it is sent in, also as part of an address. For errors: a server can repeat what it got. */
export function withoutJiraToken(text: string, email: string, token: string): string {
  // The longer form first: it could hold the other.
  return [basic(email, token), token].flatMap(form => [form, encodeURIComponent(form)]).reduce((rest, form) => rest.replaceAll(form, '[token]'), text);
}
