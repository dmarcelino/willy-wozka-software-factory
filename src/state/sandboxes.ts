import type { Database } from 'bun:sqlite';
import { now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

/** For the work on a ticket, or for its triage. A ticket has at most one of each. */
const KINDS = ['work', 'triage'] as const;
export type SandboxKind = (typeof KINDS)[number];

/** One that is `making` is not complete, or not there any more. It is removed and made again before it is used. */
const STATES = ['making', 'ready'] as const;
export type SandboxState = (typeof STATES)[number];

/** A secret that a ticket can use: its name and where it is, never its value. */
export interface SecretName {
  /** The variable in the sandbox. */
  name: string;
  /** Its name in the credential store. */
  keychain: string;
  /** For one that is added to requests on their way out: the site, and whether more than reading is open there. */
  site?: string;
  access?: 'read' | 'full';
}

export interface SandboxRecord {
  kind: SandboxKind;
  name: string;
  state: SandboxState;
  /** A fingerprint of the tools it was made with. */
  tools: string;
  /** The commit its own git repo last started from. Empty when it has not. */
  commit: string;
  secrets: SecretName[];
  /** The last answer of Claude Code in it about its plugins, as JSON. Empty when there is none. */
  plugins: string;
  /** Whether it was made with Codex. It keeps Codex for as long as it is there, also for runs without a step for it. */
  codex: boolean;
}

/** Records the sandbox of a ticket in the state `making`, in the place of the one it has of that kind. */
export function recordSandbox(store: Store, ticket: Ref, { kind, name, tools, secrets, codex }: Pick<SandboxRecord, 'kind' | 'name' | 'tools' | 'secrets' | 'codex'>): void {
  store.transaction(db => {
    const id = ticketId(db, ticket);
    db.run('DELETE FROM sandbox WHERE ticket_id = ? AND kind = ?', [id, kind]);
    db.run(
      `INSERT INTO sandbox (ticket_id, kind, name, state, tools, branch_commit, secrets, plugins, created_at, codex)
       VALUES (?, ?, ?, 'making', ?, '', ?, '', ?, ?)`,
      [id, kind, name, tools, JSON.stringify(secrets), now(), codex ? 1 : 0]
    );
  });
}

/** Throws when the ticket is not recorded. */
export function findSandbox(store: Store, ticket: Ref, kind: SandboxKind): SandboxRecord | undefined {
  return store.transaction(db => select(db, 'WHERE ticket_id = ? AND kind = ?', [ticketId(db, ticket), kind])[0]?.record);
}

/** Every sandbox that is recorded, with its ticket. */
export function allSandboxes(store: Store): { ticket: Ref; record: SandboxRecord }[] {
  return store.transaction(db => select(db, 'ORDER BY ticket_id, kind', []));
}

export function changeSandbox(store: Store, ticket: Ref, kind: SandboxKind, change: Partial<Pick<SandboxRecord, 'state' | 'commit' | 'secrets' | 'plugins' | 'codex'>>): void {
  const columns: Record<string, string | number | undefined> = {
    state: change.state, branch_commit: change.commit, secrets: change.secrets && JSON.stringify(change.secrets), plugins: change.plugins,
    codex: change.codex === undefined ? undefined : Number(change.codex),
  };
  const set = Object.entries(columns).filter((entry): entry is [string, string | number] => entry[1] !== undefined);
  store.transaction(db =>
    db.run(`UPDATE sandbox SET ${set.map(([column]) => `${column} = ?`).join(', ')} WHERE ticket_id = ? AND kind = ?`, [...set.map(([, value]) => value), ticketId(db, ticket), kind])
  );
}

export function forgetSandbox(store: Store, ticket: Ref, kind: SandboxKind): void {
  store.transaction(db => db.run('DELETE FROM sandbox WHERE ticket_id = ? AND kind = ?', [ticketId(db, ticket), kind]));
}

interface Row {
  tracker: string;
  key: string;
  kind: SandboxKind;
  name: string;
  state: SandboxState;
  tools: string;
  commit: string;
  secrets: string;
  plugins: string;
  codex: number;
}

function select(db: Database, where: string, values: (string | number)[]): { ticket: Ref; record: SandboxRecord }[] {
  const rows = db
    .query<Row, (string | number)[]>(
      `SELECT tracker, key, kind, name, state, tools, branch_commit AS "commit", secrets, plugins, codex FROM sandbox JOIN ticket ON ticket.id = ticket_id ${where}`
    )
    .all(...values);
  return rows.map(({ tracker, key, secrets, codex, ...record }) => {
    if (!KINDS.includes(record.kind) || !STATES.includes(record.state)) {
      throw new Error(`A sandbox of ticket ${key} of ${tracker} is in a state this version does not know: ${record.kind}, ${record.state}`);
    }
    return { ticket: { tracker, key }, record: { ...record, secrets: JSON.parse(secrets) as SecretName[], codex: codex === 1 } };
  });
}
