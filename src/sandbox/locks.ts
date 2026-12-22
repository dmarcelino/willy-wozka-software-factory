import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Layout } from '../layout.ts';
import { tryLock, waitForLock } from '../lock.ts';
import type { SandboxKind } from '../state/sandboxes.ts';
import type { Ref } from '../state/tickets.ts';
import { ticketFolder } from '../worktree/names.ts';

/** A step can take hours, and others wait for it. */
const LONGEST_STEP_MS = 24 * 60 * 60_000;

/** Stops of a shell's sandbox in a row that may each see it running before the step fails: a shell starting it can undo one. */
const STOPS_BEFORE_FAILING = 3;

/** A step, an update or a removal that wants the sandbox, or a run of Archon that is between two steps. */
export type Ahead = 'step' | 'run';

/**
 * Who may use the sandbox of a ticket. The operating system drops the locks when their holder ends, however
 * it ends. `active` is held from the start of a run of Archon until its end. `run` is held by a step, an update or a
 * removal, also while it waits. `sandbox` is held by whoever uses the sandbox now, a shell included. The steps of
 * a run are processes of their own, so they must not look at `active`.
 */
export class SandboxLocks {
  private readonly active: string;
  private readonly run: string;
  private readonly sandbox: string;

  constructor(layout: Pick<Layout, 'sandboxes'>, private readonly ticket: Ref, kind: SandboxKind) {
    const path = join(layout.sandboxes, 'locks', `${ticketFolder(ticket)}.${kind}`);
    [this.active, this.run, this.sandbox] = [`${path}.active`, `${path}.run`, `${path}.sandbox`];
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }

  /** For a run, which waits for no other one. Returns undefined when there is one. */
  async tryRun(): Promise<(() => void) | undefined> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const end = tryLock(this.active);
      if (end !== undefined) return end;
      // A shell can be looking at the same moment.
      await Bun.sleep(50 + Math.random() * 100);
    }
    return undefined;
  }

  /** Waits for another step, and closes an open shell with `stopShell`. Returns the function that gives both back. */
  async take(stopShell: () => Promise<void>, signal?: AbortSignal, waitMs = LONGEST_STEP_MS): Promise<() => void> {
    const { key, tracker } = this.ticket;
    const endRun = await waitForLock(this.run, `another step of ticket ${key} of ${tracker}`, waitMs, signal);
    try {
      let refused = 0;
      for (;;) {
        const endSandbox = tryLock(this.sandbox);
        if (endSandbox !== undefined) {
          // The shell let go after a stop that failed: stopped again now, when no shell can start it any more.
          if (refused > 0) {
            try {
              await stopShell();
            } catch (error) {
              endSandbox();
              throw error;
            }
          }
          return () => {
            endSandbox();
            endRun();
          };
        }
        if (signal?.aborted) throw new Error(`Waiting for the sandbox of ticket ${key} of ${tracker} was stopped`);
        // Again and again, because a shell can have the lock before its program has started. Its start of the
        // sandbox can also come just after a stop, which then sees it running: only a stop that fails each time fails.
        try {
          await stopShell();
          refused = 0;
        } catch (error) {
          if (++refused >= STOPS_BEFORE_FAILING) throw error;
        }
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

  /**
   * Takes the sandbox without waiting, while no run is active. Returns who is in the way when it does not get it.
   * A run that begins later waits for it, because it opens the ticket first.
   */
  async tryIdle(): Promise<(() => void) | Ahead | 'shell'> {
    const first = await this.ahead();
    if (first !== undefined) return first;
    const end = this.tryTake();
    if (end === undefined) return (await isHeld(this.run)) ? 'step' : 'shell';
    // One can have begun since, and be between two steps by now.
    if (!(await isHeld(this.active))) return end;
    end();
    return 'run';
  }

  /** For a shell, which waits for nobody. Returns who is in the way when it does not get the sandbox. */
  async tryShell(): Promise<(() => void) | Ahead | 'shell'> {
    return (await this.ahead()) ?? tryLock(this.sandbox) ?? 'shell';
  }

  /** Whether a run of the ticket is active: some process holds its `active` lock. */
  async isActive(): Promise<boolean> {
    return await isHeld(this.active);
  }

  /** Who goes before a shell, if there is anybody. */
  async ahead(): Promise<Ahead | undefined> {
    if (await isHeld(this.run)) return 'step';
    return (await isHeld(this.active)) ? 'run' : undefined;
  }
}

async function isHeld(path: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const end = tryLock(path);
    if (end !== undefined) {
      end();
      return false;
    }
    // Another shell can be looking at the same moment.
    await Bun.sleep(50 + Math.random() * 100);
  }
  return true;
}
