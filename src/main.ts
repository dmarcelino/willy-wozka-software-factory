#!/usr/bin/env bun
import { runCli } from './cli.ts';
import { embeddedManifest } from './manifest.ts';

process.exitCode = await runCli(process.argv.slice(2), {
  manifest: embeddedManifest(),
  env: process.env,
  out: line => console.log(line),
  // Not with `console.error`, which makes every line red in a terminal.
  err: line => void process.stderr.write(`${line}\n`),
});
