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

3. Wait for the `release` workflow. It runs all tests, builds Archon at the pinned commit, installs and updates the factory with the real Archon, and then creates the draft. When anything fails there is no draft.
4. Open the draft on GitHub. It should have five files: `wozka-darwin-arm64`, `archon-package-darwin-arm64.tar.gz`, `install.sh`, `version.txt` and `checksums.txt`.
5. To try the draft, download all five files into one folder and install from it into a scratch folder:

   ```bash
   WOZKA_HOME="$HOME/wozka-trial" WOZKA_RELEASE_URL="$HOME/Downloads/draft" bash "$HOME/Downloads/draft/install.sh"
   ```

6. Run the sandbox suite on the same folder, on a Mac where sbx is ready ([testing.md](testing.md)). CI cannot do this, and nothing checks that you did. Do not publish a draft for which it fails.

   ```bash
   git checkout v0.2.0
   bun install --frozen-lockfile
   WOZKA_SANDBOX_RELEASE="$HOME/Downloads/draft" bun run test:sandbox
   ```

7. Publish the draft, as the latest release. From then on the installer and `wozka update` offer it.

## Withdraw a bad release

Delete the release on GitHub, or mark an earlier one as the latest. New installations then get the earlier one.

This does not help machines that already have the bad release, because an update never goes back to an older version. For them, publish a fixed release with a higher version.

## Build one locally

```bash
bun run build:archon --work /tmp/wozka-build --out /tmp/wozka-build/archon-package.tar.gz
bun run build:release --archon-package /tmp/wozka-build/archon-package.tar.gz --out dist
WOZKA_E2E_WORK=/tmp/wozka-build WOZKA_E2E_PACKAGE=/tmp/wozka-build/archon-package.tar.gz bun run test:e2e
```

## Move the pin to Archon 0.20

`pins.json` names the Archon commit and the sbx versions the factory was tested with. At the moment Archon is built from a commit that is not part of any Archon release. When Archon 0.20 is out, do this in a change of its own:

1. Set `commit` to the full commit of the `v0.20.0` tag and `version` to `0.20.0`.
2. Replace the build in `scripts/build-archon.ts` by a download of the official programs, checked against their published hashes, and let `archon provider add claude` fill `archon/plugins`. Then delete `scripts/archon-receipt.ts`.
3. Keep the layout of the package, so that installed factories can update to it.
4. Run the end-to-end tests, and look at what the new Archon reads from a repo: [testing.md](testing.md#look-at-what-a-new-archon-reads-from-a-repo). Check that an installed factory with `0.20.0-wozka.3ff489a92` updates and keeps its runs.
