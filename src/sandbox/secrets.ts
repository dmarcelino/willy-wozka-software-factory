import type { Secrets } from '../credentials/secrets.ts';
import type { SecretName } from '../state/sandboxes.ts';
import { type Site, siteName } from './sites.ts';

/** Variables that change how programs work, in the sandbox or of the sbx on this machine that passes them on. */
const REFUSED = [
  /^(CLAUDE|ANTHROPIC|WOZKA|ARCHON|SBX|MCP|DOCKER|GIT|LD|DYLD|XDG|GO|PYTHON|NODE|NPM_CONFIG|MAVEN|GRADLE|JAVA|JDK|BUN|SSL|REQUESTS|CURL|SSH)(_|$)/i,
  /^GO(DEBUG|PROXY|FLAGS|ROOT|PATH)$/i,
  /^(PATH|HOME|USER|LOGNAME|SHELL|PWD|OLDPWD|IFS|ENV|BASH_ENV|BASHOPTS|SHELLOPTS|PROMPT_COMMAND|PS[0-4]|TERM|TMPDIR|LANG|LC_.*|TZ|EDITOR|VISUAL|PAGER|IS_SANDBOX)$/i,
  /_PROXY$|^PROXY_/i,
];

/** Throws unless the factory can give these secrets to a sandbox. Knows no values. */
export function assertSecrets(secrets: readonly SecretName[]): void {
  const seen = new Set<string>();
  for (const { name, site, access } of secrets) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new Error(`${JSON.stringify(name.slice(0, 100))} cannot be the name of a variable, so no secret can have it`);
    if (REFUSED.some(pattern => pattern.test(name))) throw new Error(`A secret cannot be called ${name}: that variable changes how programs in the sandbox work`);
    if (seen.has(name)) throw new Error(`Two secrets are called ${name}`);
    seen.add(name);
    if (site !== undefined && siteName(site) !== site) throw new Error(`The site of the secret ${name} has to be in lower case: ${site}`);
    // sbx takes no other names for these.
    if (site !== undefined && !/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error(`The name of a secret for a site has to be in upper case: ${name}`);
    if (site === undefined && access !== undefined) throw new Error(`The secret ${name} has an access but no site`);
  }
}

/** The sites of secrets that are put into requests on their way out. */
export function sitesOf(secrets: readonly SecretName[]): Site[] {
  return secrets.flatMap(({ site, access = 'read' }) => (site === undefined ? [] : [{ host: site, port: 443, access }]));
}

export interface Value extends SecretName {
  value: string;
}

/** Reads all values. One that is missing is an error before anything starts. */
export async function valuesOf(secrets: readonly SecretName[], keychain: Secrets): Promise<Value[]> {
  const values: Value[] = [];
  // One after the other, because macOS can ask about each.
  for (const secret of secrets) {
    const value = await keychain(secret.keychain);
    // A shorter one cannot be told from other text, so sbx could not hide it in what the site answers.
    if (secret.site !== undefined && value.length < 8) throw new Error(`The secret ${secret.keychain} is too short. One for a site needs at least 8 characters.`);
    values.push({ ...secret, value });
  }
  return values;
}
