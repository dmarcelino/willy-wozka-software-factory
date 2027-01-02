/**
 * The labels of the runners that GitHub hosts, in lower case: design decision 1 of judge-each-push. Any other label can be one
 * that somebody gave to a runner of their own. They are from GitHub's documentation, and docs/github.md has them with the day
 * (`test/github-docs.test.ts` compares the two). Larger runners for Linux and Windows are not in it: an organization chooses
 * their labels itself.
 */
export const HOSTED_RUNNERS: readonly string[] = [
  'ubuntu-latest', 'ubuntu-26.04', 'ubuntu-24.04', 'ubuntu-22.04', 'ubuntu-26.04-arm', 'ubuntu-24.04-arm', 'ubuntu-22.04-arm', 'ubuntu-slim',
  'windows-latest', 'windows-2025', 'windows-2025-vs2026', 'windows-2022', 'windows-11-arm', 'windows-11-vs2026-arm',
  'macos-latest', 'macos-26', 'macos-15', 'macos-26-intel', 'macos-15-intel', 'xcode-27',
  'macos-latest-large', 'macos-26-large', 'macos-15-large', 'macos-latest-xlarge', 'macos-26-xlarge', 'macos-15-xlarge', 'xcode-27-xlarge',
];
