// docs/mcp.md against the server: its table of tools, and the commands that add it.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../src/cli.ts';
import { isSecurity, SETTINGS } from '../src/config/keys.ts';
import { layoutOf } from '../src/layout.ts';
import { toolsFor } from '../src/mcp/tools.ts';
import { tempDir } from './helpers.ts';

const root = join(import.meta.dir, '..');
const doc = readFileSync(join(root, 'docs', 'mcp.md'), 'utf8');
const tools = toolsFor({ layout: () => layoutOf(tempDir()), env: {}, self: [] });

test('the table has every tool, with its kind', () => {
  const rows = [...doc.matchAll(/^\| `([a-z_]+)` \| .+ \| ([a-z ]+) \|$/gm)].map(([, name, kind]) => [name, kind]);
  const kindOf = ({ name, acts, annotations: { readOnlyHint, openWorldHint } }: (typeof tools)[number]) => {
    expect(readOnlyHint).toBe(!acts);
    if (!acts) return 'reads';
    if (name === 'change_configuration') return 'acts or asks';
    return openWorldHint === true ? 'acts' : 'asks';
  };
  expect(rows).toEqual(tools.map(tool => [tool.name, kindOf(tool)]));
});

test('the settings that change at once are those that protect nothing', () => {
  const row = /^\| `change_configuration` \| (.+) \|/m.exec(doc)![1]!;
  expect([...row.matchAll(/`([a-z.]+)`/g)].map(([, key]) => key)).toEqual(SETTINGS.filter(setting => !isSecurity(setting)).map(({ key }) => key));
});

test('the commands that add it are those of its help, and the README shows that help', async () => {
  const lines: string[] = [];
  await runCli(['help', 'mcp'], { manifest: undefined, env: {}, out: line => lines.push(line), err: () => {} });
  const help = lines.join('\n');
  const commands = [...doc.matchAll(/^(?:claude|codex) mcp add .+$/gm)].map(([line]) => line);
  expect(commands).toEqual(['claude mcp add --scope user wozka -- wozka mcp', 'codex mcp add wozka -- wozka mcp', 'codex mcp add wozka --env WOZKA_HOME=/path/to/factory -- wozka mcp']);
  for (const command of commands.slice(0, 2)) expect(help).toContain(command);
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  expect(/### `wozka mcp`\n[^#]*?```\n([\s\S]*?)\n```/.exec(readme)?.[1]).toBe(help);
});

test('the rules for Claude Code name every tool that acts, and only those', () => {
  const { permissions } = JSON.parse(/```json\n([\s\S]*?)```/.exec(doc)![1]!);
  const acting = tools.filter(({ name, acts }) => acts && !name.startsWith('request_')).map(({ name }) => `mcp__wozka__${name}`);
  expect(permissions).toEqual({ ask: acting });
});
