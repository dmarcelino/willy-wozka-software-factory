import { CLAUDE_PROVIDER, matches, type Provider, type Site } from './sites.ts';

/** A credential the developer stored in sbx. Never its value. */
export interface Stored {
  /** The service, such as `github`, or a name of the developer's own. */
  name: string;
  /** The sites it is for, when sbx says so itself. */
  sites?: readonly string[];
}

/**
 * Where sbx adds the credential of a service to a request, also when the program did not ask for one.
 * From "Built-in services" in https://docs.docker.com/ai/sandboxes/security/credentials/, read on 17 December 2026.
 */
const SERVICES: Readonly<Record<string, readonly string[]>> = {
  anthropic: ['api.anthropic.com'],
  cursor: ['api2.cursor.sh', 'api3.cursor.sh', 'repo42.cursor.sh', 'cursor.com'],
  droid: ['api.factory.ai', 'app.factory.ai', 'relay.factory.ai'],
  github: ['api.github.com', 'github.com', 'raw.githubusercontent.com', 'gist.github.com', 'copilot.github.com', 'api.githubcopilot.com'],
  google: ['generativelanguage.googleapis.com', 'oauth2.googleapis.com', 'aiplatform.googleapis.com', 'vertexai.googleapis.com'],
  groq: ['api.groq.com'],
  mistral: ['api.mistral.ai'],
  nebius: ['api.studio.nebius.com', 'api.tokenfactory.nebius.com'],
  openai: ['api.openai.com', 'openai.com', 'chatgpt.com', 'www.chatgpt.com'],
  openrouter: ['openrouter.ai'],
  xai: ['api.x.ai'],
};

/**
 * Throws when a program in the sandbox could use a credential of the developer, other than the one for the provider of
 * the agent that works in it. That one counts only at the provider's own sites: at another, a key could be used in the
 * place of a plan. `known` are the sites of the factory's own, for which no service has a credential.
 */
export function assertNoOtherCredential(sites: readonly Site[], stored: readonly Stored[], known: ReadonlySet<string>, provider: Provider = CLAUDE_PROVIDER): void {
  for (const { name, sites: own } of stored) {
    const isIts = name === provider.service && own === undefined;
    const its = own ?? SERVICES[name];
    if (its === undefined) {
      const asked = sites.find(site => !known.has(site.host));
      if (asked === undefined) continue;
      throw new Error(
        `sbx has a credential stored for ${name}, and the factory cannot tell for which sites it is used. The sandbox asks for ${asked.host}, so it was ` +
          `not started. To go on without that credential: sbx secret rm ${name}`
      );
    }
    const hit = sites.find(site => !(isIts && provider.sites.some(({ host }) => host === site.host)) && its.some(pattern => matches(pattern.toLowerCase(), site.host)));
    if (hit !== undefined) {
      throw new Error(
        `sbx would add the credential you stored for ${name} to requests for ${hit.host}, and a program in the sandbox could use it. So the sandbox was not started. ` +
          `Take ${hit.host} off the list, or remove the credential: sbx secret ls`
      );
    }
  }
}
