# Releasing

A release is built by GitHub Actions from a version tag and left as a draft. Nobody gets it until a person publishes it. Whoever can publish a release can run code on every user's machine at their next update, so keep that group small.

No release has been made yet, so these steps have not been tried. Before the first one, work through "Before the first release" in the tasks of the OpenSpec change `install-and-update`.

## Make a release

1. Set the new `version` in `package.json` and merge that to `main`.
2. Tag that commit and push the tag:

   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. Wait for the `release` workflow. It first runs what CI also runs at night ([testing.md](testing.md#what-runs-in-ci)). On macOS, on Linux on x64 and on Linux on arm64 it runs the unit tests, builds Archon at the pinned commit, installs and updates the factory with the real Archon, and builds the files of that platform. On both Linux it also runs the tests of the credential store with a real keyring. GitHub sometimes has no runner with macOS free for 15 minutes and then ends the job: start the failed jobs again.
4. Approve the job `sandbox`, which waits for that in the environment `sandbox-approval`. It installs the Linux files for x64 on a machine with a real sbx, and fails when a check of the installation fails or did not run. GitHub keeps the files for 7 days, so approve it within that time. Its log has numbers only: [testing.md](testing.md) says how to read the rest. After it, the workflow creates the draft. When anything fails on one platform there is no draft, for none of them.
5. Open the draft on GitHub. It should have nine files:

   | Platform | Program | Archon package |
   |---|---|---|
   | macOS on Apple silicon | `wozka-darwin-arm64` | `archon-package-darwin-arm64.tar.gz` |
   | Linux on x64 | `wozka-linux-x64` | `archon-package-linux-x64.tar.gz` |
   | Linux on arm64 | `wozka-linux-arm64` | `archon-package-linux-arm64.tar.gz` |

   and `install.sh`, `version.txt` and `checksums.txt`.
6. To try the draft, download all nine files into one folder and install from it into a scratch folder:

   ```bash
   WOZKA_HOME="$HOME/wozka-trial" WOZKA_RELEASE_URL="$HOME/Downloads/draft" bash "$HOME/Downloads/draft/install.sh"
   ```

7. Run the sandbox suite on the same folder, on a Mac where sbx is ready ([testing.md](testing.md)). The workflow has no Mac with sbx, and nothing checks that you did this. Do not publish a draft for which it fails.

   ```bash
   git checkout v0.2.0
   bun install --frozen-lockfile
   WOZKA_SANDBOX_RELEASE="$HOME/Downloads/draft" bun run test:sandbox
   ```

8. Take one small ticket through every real part, with the same folder. **This uses your Claude plan**, and needs a repo made for tests: [testing.md](testing.md#the-run-with-every-part-real).

   ```bash
   WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_MODEL=1 WOZKA_SANDBOX_RELEASE="$HOME/Downloads/draft" bun run test:real
   ```

   Publish the draft only when this passes. Nothing checks that you did it. When it fails, look for the reason first: the error names the last run and the folder with its logs. A model does not do the same twice, so then run it again. Do not publish while the reason is a fault of the factory: fix that, and make a new draft.

9. Publish the draft, as the latest release. From then on the installer and `wozka update` offer it.

**Not tested on a sandbox: the files for Linux on arm64.** The workflow builds them there, and makes no draft unless the unit tests, the end-to-end tests and the tests of the keyring pass there. GitHub's arm64 runner cannot start a sandbox: it had no `/dev/kvm` on 26 December 2026. When it gets it, add it to the job `sandbox` in `.github/workflows/release.yml`, and to `RUNNERS` in `scripts/sandbox-ci.ts`.

## Withdraw a bad release

Delete the release on GitHub, or mark an earlier one as the latest. New installations then get the earlier one.

This does not help machines that already have the bad release, because an update never goes back to an older version. For them, publish a fixed release with a higher version.

## Build one locally

```bash
bun run build:archon --work /tmp/wozka-build --out /tmp/wozka-build/archon-package.tar.gz
bun run build:release --archon-package /tmp/wozka-build/archon-package.tar.gz --out dist
WOZKA_E2E_WORK=/tmp/wozka-build WOZKA_E2E_PACKAGE=/tmp/wozka-build/archon-package.tar.gz bun run test:e2e
```

This makes a release for the platform of the machine alone, which is enough to try it there and for the sandbox suite. A release for every platform needs the parts of each: the workflow makes them with `bun run build:release platform` on each platform, and puts them together with `bun run build:release complete`, which refuses a folder in which one is missing.

The package holds Archon and its providers for Claude and for Codex, all built from the pinned commit. The build fails when the packed Archon does not accept one of them. Nothing of Claude Code or Codex itself is in it.

## Move the pin to Archon 0.20

`pins.json` names the Archon commit and the sbx versions the factory was tested with. At the moment Archon is built from a commit that is not part of any Archon release. When Archon 0.20 is out, do this in a change of its own:

1. Set `commit` to the full commit of the `v0.20.0` tag and `version` to `0.20.0`.
2. Replace the build in `scripts/build-archon.ts` by a download of the official programs, checked against their published hashes, and let `archon provider add claude codex` fill `archon/plugins`. Then delete `scripts/archon-receipt.ts`.
3. Keep the layout of the package, so that installed factories can update to it.
4. Run the end-to-end tests, and look at what the new Archon reads from a repo: [testing.md](testing.md#look-at-what-a-new-archon-reads-from-a-repo). Check that an installed factory with `0.20.0-wozka.3ff489a92` updates and keeps its runs.

## Move to another version of Codex

`codex` in `pins.json` names the version of Codex that the factory installs in sandboxes, and the SHA-512 of its two packages for Linux. It is the version that the pinned Archon was built against (`@openai/codex` in Archon's `packages/providers/package.json`), so look there first when the pin of Archon moves. The messages between the two are not declared stable. Do this in a change of its own, with `0.176.0` as the example:

1. Ask the npm registry for the checksums. Each processor has a package of its own:

   ```bash
   npm view @openai/codex@0.176.0-linux-arm64 dist.integrity
   npm view @openai/codex@0.176.0-linux-x64 dist.integrity
   ```

2. Set `version` to `0.176.0`, and `sha512.arm64` and `sha512.x64` to what follows `sha512-` in the two answers. When Archon has the same version, its `bun.lock` holds the same values.
3. Run `bun test test/codex-talk.test.ts`. It compares the factory's lists of messages with the source of the pinned Archon, and only when the checkout of `build:archon` is in `.scratch/archon-build/work`. Without that, the comparison is reported as skipped. It says nothing about the new Codex.
4. Run `sandbox/codex.test.ts` on a machine where sbx is ready ([testing.md](testing.md#the-sandbox-suite)). It installs the new version with its checksum, has it work through the factory's lists, and looks at what it sends and where. A message that the new version sends and the factory does not know is left out without a word, so read the changes of Codex's app-server too.

A ticket whose sandbox has Codex gets a new sandbox at its next run, around the same worktree. The others keep theirs (`test/ticket-codex.test.ts`, "another version in the release…").
