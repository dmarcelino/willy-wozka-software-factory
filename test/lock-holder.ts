// Takes the lock at the given path, says so, and keeps it until it is killed.
import { takeLock } from '../src/lock.ts';

takeLock(process.argv[2]!);
console.log('locked');
setInterval(() => {}, 1000);
