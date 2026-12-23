# Proposal

## Why

When a key is in `config.yaml` twice, the factory uses the last one and says nothing. A second `people` in a project drops the first list, a second `limits` drops the lower limits, and a second `apps` makes the factory post under the developer's account again. The file decides who can start work and how much it may do (section 10 of `requirements.md`), so what the developer reads in it has to be what counts.

It was found on 23 December 2026, after the change `github-app-comments`. That change also left a gap: the spec says that an owner that is there twice under `apps` is refused, but the same owner in the same spelling is accepted. `wozka config` refuses a double key at the top level only, while `docs/configuration.md` says that it refuses any.

## What Changes

- **BREAKING: a `config.yaml` with a key twice in the same map is refused**, at every level, wherever the factory reads the file. The message names the key and the lines of both. A file with a double key that works today is refused after the update, until the developer removes one.
- **`wozka config` and the MCP server use the same check**, for showing and for changing, so they refuse nested double keys too.
- **A key in a rare form of YAML is refused** when the factory cannot tell whether it is there twice, such as `? people` or `*name :`. The message asks to write the key plainly.
- **The docs say what is true**: `docs/configuration.md` lists the double key under what is refused.

Decided by the maintainer on 23 December 2026: refuse at every level, not only at the top.

Decided in this proposal:

| Choice | Reason |
|---|---|
| Refuse, not warn | A warning at the start of `wozka watch` is missed by the steps that read the file later, and every other mistake in the file is refused |
| Refuse a rare form that cannot be checked | To let it through would keep the gap open without a word. None of these forms is in the docs, and each has a plain one |
| `<<` twice in one map is refused as well | It is a key as any other. `<<: [*a, *b]` says the same |
| No new dependency | Bun's own parser can answer the question (`design.md`, decision 1), and a second parser could read a file differently |

Out of scope: the other YAML that the factory reads, which is `.wozka/sandbox.yaml` (it refuses a double `sites` or `tools` already), workflows, and the answer of triage. A key that is there once and overrides a merged value (`<<: *base`) stays allowed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `machine-configuration`: a key that is there twice is refused at every level, and so is one that cannot be checked.
- `configuration-changes`: a file with a double key at any level is neither shown nor changed by the command or through the MCP server.

## Impact

- `src/config/machine.ts` (the one place that reads the file), `src/control/config-change.ts`, `src/config/edit.ts` (its check of the top level goes), and a new source for the check.
- `docs/configuration.md`; the local `docs/factory/configuration.md`.
- No new dependency, and no change in stored data. This is no piece of `build-plan.md`; it completes what pieces 10, 21 and 24 built.
