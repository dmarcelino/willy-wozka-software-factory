import { assertSha256, now, type Store } from './store.ts';

/** Records that the developer approved exactly this content of a repo. Earlier approvals stay valid. */
export function approve(store: Store, repo: string, content: string): void {
  assertSha256(content);
  store.transaction(db => db.run('INSERT INTO approval (repo, content, approved_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [repo, content, now()]));
}

export function isApproved(store: Store, repo: string, content: string): boolean {
  assertSha256(content);
  return store.transaction(db => db.query('SELECT 1 FROM approval WHERE repo = ? AND content = ?').get(repo, content) !== null);
}
