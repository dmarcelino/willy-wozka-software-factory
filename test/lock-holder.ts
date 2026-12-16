// Takes the lock at the given path, says so, and keeps it until it is killed.
// Usage: lock-holder.ts <path> [<moment to ask for it, in milliseconds>]
import { takeLock } from '../src/lock.ts';

while (Date.now() < Number(process.argv[3] ?? 0)) {}
takeLock(process.argv[2]!);
console.log('locked');
setInterval(() => {}, 1000);
