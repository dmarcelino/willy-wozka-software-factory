// Runs inside an Archon checkout, at build time only. Nothing of it ships.
// Installs a locally built provider, for Claude or for Codex, through Archon's own installer, which
// questions the provider and writes the receipt Archon wants to see. This is the only place that imports Archon's
// code, an exception the maintainer approved. It goes away when the pin moves to a released Archon.
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const [name, provider, pluginsDir, version, commit] = process.argv.slice(2);
if (!name || !provider || !pluginsDir || !version || !commit) {
  throw new Error('Usage: archon-receipt.ts <claude or codex> <provider> <plugins folder> <version> <commit>');
}
const checkout = process.cwd();
const { installBinaryPlugin } = await import(join(checkout, 'packages/cli/src/commands/plugin-binary'));
const { parsePluginRef } = await import(join(checkout, 'packages/cli/src/commands/plugin-source'));
const { maintainedProviderPluginId, providerManifestSchema } = await import(join(checkout, 'packages/plugin-manifest/src/index'));

const tag = `v${version}`;
const manifest = providerManifestSchema.parse(await Bun.file(`plugins/provider-${name}/archon-plugin.json`).json());
const bytes = new Uint8Array(await Bun.file(provider).arrayBuffer());
const sha256 = createHash('sha256').update(bytes).digest('hex');
await installBinaryPlugin(
  parsePluginRef(`${maintainedProviderPluginId(name)}@${tag}`),
  { kind: 'provider', tag, commit, manifest },
  [],
  [],
  undefined,
  { pluginsDir, archonVersion: version, projectDir: checkout },
  async () => [{ path: manifest.executable, bytes, sha256, label: manifest.executable, digestSource: 'the local build' }]
);
