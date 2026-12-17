import { assertSha256, now, type Store } from './store.ts';

/** What an approval is for: a repo's `.archon/` folder, or its `.wozka/sandbox.yaml`. */
export type ApprovalKind = 'archon' | 'sandbox';

export interface Approval {
  repo: string;
  kind: ApprovalKind;
  /** The SHA-256 of what was approved. */
  content: string;
  approvedAt: string;
}

/** Records that the developer approved exactly this content of a repo. Earlier approvals stay valid. */
export function approve(store: Store, repo: string, kind: ApprovalKind, content: string): void {
  assertSha256(content);
  store.transaction(db =>
    db.run('INSERT INTO repo_approval (repo, kind, content, approved_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [repo, kind, content, now()])
  );
}

export function isApproved(store: Store, repo: string, kind: ApprovalKind, content: string): boolean {
  assertSha256(content);
  return store.transaction(db => db.query('SELECT 1 FROM repo_approval WHERE repo = ? AND kind = ? AND content = ?').get(repo, kind, content) !== null);
}

/** What was approved, of one repo or of all. The latest comes first. */
export function approvalsOf(store: Store, repo?: string): Approval[] {
  return store.transaction(db =>
    db
      .query<Approval, [string | null, string | null]>(
        'SELECT repo, kind, content, approved_at AS approvedAt FROM repo_approval WHERE ? IS NULL OR repo = ? ORDER BY approved_at DESC, rowid DESC'
      )
      .all(repo ?? null, repo ?? null)
  );
}

/** Takes back every approval of a repo, and returns what they were. */
export function revoke(store: Store, repo: string): Approval[] {
  return store.transaction(db =>
    db.query<Approval, [string]>('DELETE FROM repo_approval WHERE repo = ? RETURNING repo, kind, content, approved_at AS approvedAt').all(repo)
  );
}
