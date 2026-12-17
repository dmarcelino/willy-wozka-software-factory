import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Layout } from '../layout.ts';
import { tryLock, waitForLock } from '../lock.ts';
import type { SandboxKind } from '../state/sandboxes.ts';
import type { Ref } from '../state/tickets.ts';
import { ticketFolder } from '../worktree/names.ts';

/** A step can take hours, and others wait for it. */
const LONGEST_STEP_MS = 24 * 60 * 60_000;

/**
 * Who may use the sandbox of a ticket. The operating system drops both locks when their holder ends, however
 * it ends. `run` is held by a step, an update or a removal, also while it waits. `sandbox` is held by whoever
 * uses the sandbox now, a shell included.
 */
export class SandboxLocks {
  private readonly run: string;
  private readonly sandbox: string;

  constructor(layout: Pick<Layout, 'sandboxes'>, private readonly ticket: Ref, kind: SandboxKind) {
    const path = join(layout.sandboxes, 'locks', `${ticketFolder(ticket)}.${kind}`);
    [this.run, this.sandbox] = [`${path}.run`, `${path}.sandbox`];
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }

  /** Waits for another step, and closes an open shell with `stopShell`. Returns the function that gives both back. */
  async take(stopShell: () => Promise<void>, signal?: AbortSignal, waitMs = LONGEST_STEP_MS): Promise<() => void> {
    const { key, tracker } = this.ticket;
    const endRun = await waitForLock(this.run, `another step of ticket ${key} of ${tracker}`, waitMs, signal);
    try {
      for (;;) {
        const endSandbox = tryLock(this.sandbox);
        if (endSandbox !== undefined) {
          return () => {
            endSandbox();
            endRun();
          };
        }
        if (signal?.aborted) throw new Error(`Waiting for the sandbox of ticket ${key} of ${tracker} was stopped`);
        // Again and again, because a shell can have the lock before its program has started.
        await stopShell();
        await Bun.sleep(300);
      }
    } catch (error) {
      endRun();
      throw error;
    }
  }

  /** Takes both without waiting, or neither. */
  tryTake(): (() => void) | undefined {
    const endRun = tryLock(this.run);
    if (endRun === undefined) return undefined;
    const endSandbox = tryLock(this.sandbox);
    if (endSandbox === undefined) {
      endRun();
      return undefined;
    }
    return () => {
      endSandbox();
      endRun();
    };
  }

  /** For a shell, which waits for nobody. Returns who is in the way when it does not get the sandbox. */
  async tryShell(): Promise<(() => void) | 'run' | 'shell'> {
    if (await this.runWaits()) return 'run';
    return tryLock(this.sandbox) ?? 'shell';
  }

  /** Whether a step, an update or a removal wants the sandbox. */
  async runWaits(): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const endRun = tryLock(this.run);
      if (endRun !== undefined) {
        endRun();
        return false;
      }
      // Another shell can be looking at the same moment.
      await Bun.sleep(50 + Math.random() * 100);
    }
    return true;
  }
}
