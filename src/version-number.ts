/** Release versions are MAJOR.MINOR.PATCH, nothing else, so that they order without surprises. */
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export function isVersion(text: string): boolean {
  return VERSION.test(text);
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map(text => {
    if (!isVersion(text)) throw new Error(`"${text}" is not a version like 1.2.3`);
    return text.split('.').map(Number);
  });
  for (let i = 0; i < 3; i++) {
    const difference = (left?.[i] ?? 0) - (right?.[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}
