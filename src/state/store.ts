import { Database } from 'bun:sqlite';
import { closeSync, existsSync, openSync } from 'node:fs';
import type { Layout } from '../layout.ts';
import { Told } from '../told.ts';

/**
 * The form of the store, as steps that build on each other. The store keeps how many it has had.
 * Never change a step that was released: add one at the end. See docs/state.md.
 */
export const STEPS: readonly string[] = [
  `CREATE TABLE ticket (
     id INTEGER PRIMARY KEY,
     tracker TEXT NOT NULL COLLATE NOCASE,
     key TEXT NOT NULL COLLATE NOCASE,
     stage TEXT NOT NULL,
     created_at TEXT NOT NULL,
     changed_at TEXT NOT NULL,
     UNIQUE (tracker, key)
   ) STRICT;
   CREATE TABLE announced_comment (
     id INTEGER PRIMARY KEY,
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     tracker TEXT NOT NULL COLLATE NOCASE,
     key TEXT NOT NULL COLLATE NOCASE,
     fingerprint TEXT NOT NULL,
     announced_at TEXT NOT NULL
   ) STRICT;
   CREATE TABLE own_comment (
     tracker TEXT NOT NULL COLLATE NOCASE,
     comment_id TEXT NOT NULL,
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     PRIMARY KEY (tracker, comment_id)
   ) STRICT;
   CREATE TABLE approval (
     repo TEXT NOT NULL COLLATE NOCASE,
     content TEXT NOT NULL,
     approved_at TEXT NOT NULL,
     PRIMARY KEY (repo, content)
   ) STRICT;
   CREATE TABLE usage (
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     measurement TEXT NOT NULL,
     model TEXT NOT NULL,
     input INTEGER NOT NULL,
     output INTEGER NOT NULL,
     cache_read INTEGER NOT NULL,
     cache_write INTEGER NOT NULL,
     recorded_at TEXT NOT NULL,
     PRIMARY KEY (ticket_id, measurement, model)
   ) STRICT;`,
  `CREATE TABLE worktree (
     ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
     repo TEXT NOT NULL COLLATE NOCASE,
     branch TEXT NOT NULL COLLATE NOCASE,
     base TEXT NOT NULL,
     folder TEXT NOT NULL,
     state TEXT NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (repo, branch)
   ) STRICT;`,
  `CREATE TABLE sandbox (
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     kind TEXT NOT NULL,
     name TEXT NOT NULL UNIQUE,
     state TEXT NOT NULL,
     tools TEXT NOT NULL,
     branch_commit TEXT NOT NULL,
     secrets TEXT NOT NULL,
     plugins TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (ticket_id, kind)
   ) STRICT;`,
  // Until here, only a `.wozka/sandbox.yaml` was ever approved.
  `CREATE TABLE repo_approval (
     repo TEXT NOT NULL COLLATE NOCASE,
     kind TEXT NOT NULL,
     content TEXT NOT NULL,
     approved_at TEXT NOT NULL,
     PRIMARY KEY (repo, kind, content)
   ) STRICT;
   INSERT INTO repo_approval SELECT repo, 'sandbox', content, approved_at FROM approval;
   DROP TABLE approval;`,
  // The poller: docs/poller.md.
  `CREATE TABLE thread (
     tracker TEXT NOT NULL COLLATE NOCASE,
     key TEXT NOT NULL COLLATE NOCASE,
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     kind TEXT NOT NULL,
     open INTEGER NOT NULL,
     PRIMARY KEY (tracker, key)
   ) STRICT;
   CREATE TABLE event (
     id INTEGER PRIMARY KEY,
     tracker TEXT NOT NULL COLLATE NOCASE,
     key TEXT NOT NULL,
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     thread TEXT NOT NULL,
     kind TEXT NOT NULL,
     actor INTEGER,
     happened_at TEXT NOT NULL,
     commit_id TEXT,
     state TEXT NOT NULL,
     recorded_at TEXT NOT NULL,
     UNIQUE (tracker, key)
   ) STRICT;
   CREATE TABLE feed (
     tracker TEXT NOT NULL COLLATE NOCASE,
     list TEXT NOT NULL,
     position TEXT NOT NULL,
     etag TEXT,
     read_at TEXT NOT NULL,
     PRIMARY KEY (tracker, list)
   ) STRICT;`,
  // The factory's own comments and the circuit breaker: docs/state.md. Events from before get what caused them from
  // their key, once, here; a trigger from before cannot say whether a label or an assignment came last.
  `ALTER TABLE thread ADD COLUMN recorded_at TEXT;
   ALTER TABLE event ADD COLUMN via TEXT;
   ALTER TABLE event ADD COLUMN comment_id TEXT;
   UPDATE event SET
     via = CASE
       WHEN key LIKE 'comment-%' OR key LIKE 'approval-comment-%' THEN 'comment'
       WHEN key LIKE 'approval-label-%' THEN 'label'
       WHEN key LIKE 'review-%' THEN 'review'
       WHEN key LIKE 'merged-%' THEN 'merge'
       WHEN key LIKE 'closed-%' OR key LIKE 'ticket-closed-%' THEN 'close'
     END,
     comment_id = CASE
       WHEN key LIKE 'comment-%' THEN key
       WHEN key LIKE 'approval-comment-%' THEN substr(key, length('approval-') + 1)
     END;
   CREATE INDEX event_by_comment ON event (tracker, comment_id) WHERE comment_id IS NOT NULL;
   CREATE TABLE activity (
     id INTEGER PRIMARY KEY,
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     kind TEXT NOT NULL,
     at TEXT NOT NULL
   ) STRICT;
   CREATE INDEX activity_by_ticket ON activity (ticket_id, kind, at);
   CREATE TABLE pause (
     ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
     reason TEXT,
     paused_at TEXT,
     noticed_at TEXT,
     resumed_at TEXT
   ) STRICT;
   ALTER TABLE own_comment ADD COLUMN unconfirmed_key TEXT;
   ALTER TABLE own_comment ADD COLUMN unconfirmed_fingerprint TEXT;`,
  // The runs of the engine: docs/state.md. No text but the name of a workflow, which is a plain name.
  `CREATE TABLE run (
     id INTEGER PRIMARY KEY,
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     event_id INTEGER REFERENCES event (id),
     workflow TEXT NOT NULL,
     engine_id TEXT,
     state TEXT NOT NULL,
     reason TEXT,
     cancel_asked_at TEXT,
     started_at TEXT NOT NULL,
     ended_at TEXT
   ) STRICT;
   CREATE INDEX run_by_state ON run (state);
   CREATE INDEX run_by_ticket ON run (ticket_id, id);`,
  // Triage and routing: docs/state.md. A run continues at most one other, and the workflow a triage chose is a plain
  // name. A notice holds no text: its kind and a fingerprint.
  `ALTER TABLE run ADD COLUMN continues INTEGER REFERENCES run (id);
   CREATE UNIQUE INDEX run_by_continued ON run (continues) WHERE continues IS NOT NULL;
   CREATE INDEX run_by_event ON run (event_id, id);
   ALTER TABLE run ADD COLUMN routed_to TEXT;
   ALTER TABLE run ADD COLUMN routed_by TEXT;
   CREATE TABLE notice (
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     kind TEXT NOT NULL,
     fingerprint TEXT NOT NULL,
     said_at TEXT NOT NULL,
     PRIMARY KEY (ticket_id, kind, fingerprint)
   ) STRICT;`,
  // The review loop and the close: docs/state.md. Whether the factory created a worktree's branch, and so may delete it
  // on GitHub. Every worktree until here was made from the base branch, on a new branch.
  `ALTER TABLE worktree ADD COLUMN own_branch INTEGER NOT NULL DEFAULT 1;`,
  // A story's spec pull request: docs/state.md. Its branch, whether the factory created it, the last commit pushed to it,
  // the name of its OpenSpec change and the workflow its approval starts: plain names and a commit, never text.
  `CREATE TABLE spec (
     ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
     repo TEXT NOT NULL COLLATE NOCASE,
     branch TEXT NOT NULL COLLATE NOCASE,
     own_branch INTEGER NOT NULL,
     pushed_commit TEXT,
     pushed_at TEXT,
     change TEXT,
     thread TEXT,
     then_workflow TEXT,
     closed INTEGER NOT NULL DEFAULT 0
   ) STRICT;`,
  // A pull request handed to the factory: docs/pull-requests.md. Its number, where its branch is, whether that is another
  // repo, and its base branch, as GitHub said them when the factory decided: plain names and a number, never text. No
  // head repo when GitHub names none, as for a fork that was deleted.
  `CREATE TABLE pull_request_ticket (
     ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
     number INTEGER NOT NULL,
     head_repo TEXT COLLATE NOCASE,
     head_branch TEXT NOT NULL,
     fork INTEGER NOT NULL,
     base TEXT NOT NULL
   ) STRICT;`,
  // A developer's own spec: docs/stories.md. Whether the developer wrote the spec, the ref its commit was fetched from
  // (none for a spec from the terminal, whose record has no thread either), and GitHub's time when the factory first read
  // a commit of a person's that it took on its own spec branch: plain names, a ref and a time, never text. Events get the
  // kind `handed-over` and the via `terminal`, which an older release refuses by name.
  `ALTER TABLE spec ADD COLUMN by_developer INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE spec ADD COLUMN source_ref TEXT;
   ALTER TABLE spec ADD COLUMN taken_at TEXT;`,
  // Tickets in Jira: docs/state.md. Jira's id of a ticket's issue and the repo of its code, empty until it is chosen; the
  // issue that other work is linked to, where a row without an id says that the factory is about to create it; and the
  // Jira account of whoever caused an event, whose `actor` is then empty. Ids, keys, names of repos and times, never text.
  `CREATE TABLE jira_ticket (
     ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
     site TEXT NOT NULL COLLATE NOCASE,
     issue_id TEXT NOT NULL,
     repo TEXT COLLATE NOCASE,
     UNIQUE (site, issue_id)
   ) STRICT;
   CREATE TABLE linked_issue (
     ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
     site TEXT NOT NULL COLLATE NOCASE,
     issue_id TEXT,
     key TEXT,
     claimed_at TEXT NOT NULL
   ) STRICT;
   ALTER TABLE event ADD COLUMN actor_account TEXT;`,
  // Work started from the developer's machine: docs/state.md, "Started from this machine". For the count of what came by
  // the MCP server in the last hour. An older release refuses the store as a whole, and does not fail at one event.
  `CREATE INDEX event_by_via ON event (via, recorded_at);`,
  // Superprojects: docs/state.md. A ticket has a worktree per repo, by the path of its folder within the ticket's. The first
  // has an empty one, as every worktree until here. How a pull request ended is not known of those until here.
  `CREATE TABLE worktree_of_part (
     ticket_id INTEGER NOT NULL REFERENCES ticket (id),
     path TEXT NOT NULL,
     repo TEXT NOT NULL COLLATE NOCASE,
     branch TEXT NOT NULL COLLATE NOCASE,
     base TEXT NOT NULL,
     folder TEXT NOT NULL,
     state TEXT NOT NULL,
     created_at TEXT NOT NULL,
     own_branch INTEGER NOT NULL DEFAULT 1,
     read_only INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (ticket_id, path),
     UNIQUE (repo, branch)
   ) STRICT;
   INSERT INTO worktree_of_part (ticket_id, path, repo, branch, base, folder, state, created_at, own_branch)
     SELECT ticket_id, '', repo, branch, base, folder, state, created_at, own_branch FROM worktree;
   DROP TABLE worktree;
   ALTER TABLE worktree_of_part RENAME TO worktree;
   ALTER TABLE thread ADD COLUMN outcome TEXT;`,
  // The account a comment is posted with: docs/state.md. GitHub's id of a GitHub App's account, or none for the developer's,
  // as for every comment until here. A number, never text.
  `ALTER TABLE announced_comment ADD COLUMN account INTEGER;`,
  // The usage budget: docs/state.md. How much of a limit of the developer's Claude plan is used, in percent, and when it
  // resets; until when a run that met a limit waits; and the run that used the tokens of a measurement, none for those until
  // here. Percentages and times, nothing else of the account.
  `CREATE TABLE plan_limit (
     name TEXT PRIMARY KEY,
     used INTEGER NOT NULL,
     resets_at TEXT NOT NULL,
     read_at TEXT NOT NULL
   ) STRICT;
   ALTER TABLE run ADD COLUMN waits_until TEXT;
   ALTER TABLE usage ADD COLUMN run_id INTEGER REFERENCES run (id);
   CREATE INDEX run_by_start ON run (started_at);`,
  // Codex: docs/state.md. Whether a sandbox was made with it. None until here was. A 0 or a 1, nothing of an OpenAI account.
  `ALTER TABLE sandbox ADD COLUMN codex INTEGER NOT NULL DEFAULT 0;`,
  // The fix branch of a pull request that was handed over: docs/pull-requests.md. Its name, whether the factory's first push
  // made it, the last commit the factory pushed to it, the one it is sending until it knows that GitHub has it, and the number of the pull request opened from it, never text.
  `CREATE TABLE pull_request_fix (
     ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
     branch TEXT NOT NULL,
     made INTEGER NOT NULL,
     pushed_commit TEXT,
     sending_commit TEXT,
     number INTEGER
   ) STRICT;`,
];

export interface StoreOptions {
  steps?: readonly string[];
  /** How long to wait when another process uses the store. */
  waitMs?: number;
}

export class Store {
  constructor(
    private readonly path: string,
    private readonly db: Database,
    private readonly version: number
  ) {}

  /** Does all of `work` or nothing of it, with no other process in between. The only way to read or write. */
  transaction<T>(work: (db: Database) => T): T {
    return explained(this.path, () =>
      this.db
        .transaction(() => {
          // A process of the previous version can still be running after an update.
          if (versionOf(this.db) !== this.version) throw newer(this.path);
          return work(this.db);
        })
        .immediate()
    );
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Opens the store, makes it when it is not there, and brings an older one up to date. Those last two
 * are refused while an update has not ended, because the factory may still go back to a version that
 * could not read the result. A process that is refused has to end, not to try again.
 */
export function openStore({ state, journal }: Pick<Layout, 'state' | 'journal'>, options: StoreOptions = {}): Store {
  const { steps = STEPS, waitMs } = options;
  const assertNoUpdate = () => {
    if (existsSync(journal)) {
      throw new Told(`An installation or update has not ended, so ${state} was not changed. Run \`wozka update\` to finish or undo it.`);
    }
  };
  if (!existsSync(state)) {
    assertNoUpdate();
    // SQLite would let other accounts read it.
    closeSync(openSync(state, 'a', 0o600));
  }
  return explained(state, () => {
    const db = connect(state, waitMs);
    try {
      if (versionOf(db) < steps.length) {
        assertNoUpdate();
        db.transaction(() => {
          // Read again: another process may have done it in the meantime.
          for (const step of steps.slice(versionOf(db))) db.run(step);
          if (versionOf(db) < steps.length) db.run(`PRAGMA user_version = ${steps.length}`);
        }).immediate();
      }
      if (versionOf(db) > steps.length) throw newer(state);
      return new Store(state, db, steps.length);
    } catch (error) {
      db.close();
      throw error;
    }
  });
}

/** Writes a copy of the store to the new file `to`, whatever its version. Changes that are not finished are not in it. */
export function copyStore(from: string, to: string, waitMs?: number): void {
  explained(from, () => {
    const db = connect(from, waitMs);
    try {
      db.run('VACUUM INTO ?', [to]);
    } finally {
      db.close();
    }
  });
}

/** Refuses anything but a SHA-256, so that no text gets into the store by mistake. Does not repeat what it got. */
export function assertSha256(value: string): void {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('This is not a SHA-256 in lower case, so it was not recorded');
}

export function now(): string {
  return new Date().toISOString();
}

function connect(path: string, waitMs = 5_000): Database {
  const db = new Database(path, { readwrite: true, create: false, strict: true });
  db.run(`PRAGMA busy_timeout = ${waitMs}`);
  db.run('PRAGMA foreign_keys = ON');
  // Without it, macOS may keep the last change in the memory of the drive.
  db.run('PRAGMA fullfsync = ON');
  return db;
}

function versionOf(db: Database): number {
  return db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version;
}

/** A store this version cannot use at all: written by a newer version, or damaged. */
export class StoreUnusable extends Error {}

function newer(path: string): Error {
  return new StoreUnusable(`${path} was changed by a newer version of the factory. This version cannot use it and changed nothing.`);
}

/** Runs `work` and turns what SQLite says into what the user can do. */
function explained<T>(path: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    const code = String((error as { code?: unknown }).code);
    if (code.startsWith('SQLITE_BUSY')) {
      throw new Told(`Another process of the factory is using ${path}. Nothing was changed.`);
    }
    if (code.startsWith('SQLITE_NOTADB') || code.startsWith('SQLITE_CORRUPT')) {
      throw new StoreUnusable(
        `${path} is damaged, and there is no backup. Move it away to start with an empty state: the factory then no longer knows its tickets, its own comments and your approvals.`
      );
    }
    throw error;
  }
}
