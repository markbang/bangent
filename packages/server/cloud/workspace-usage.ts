import type { Destination } from './storage'

export const inline = 256 * 1024
export const keys = (d: Destination) => [d.kind, d.kind === 'volume' ? d.nodeId : '', d.kind === 'volume' ? d.storage : '']

type Tier = { kind: string; node: string; storage: string; files: number; bytes: number; large: number }

// One aggregate per placement, including zero-length files. An older worker
// advancing head without the counters forces a one-time refresh on upgrade.
export function initializeUsage(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS workspace_state(id INTEGER PRIMARY KEY,version INTEGER,token TEXT,changes TEXT);
    CREATE TABLE IF NOT EXISTS workspace_tiers(kind TEXT,node TEXT,storage TEXT,files INTEGER,bytes INTEGER,large INTEGER,
      PRIMARY KEY(kind,node,storage)) WITHOUT ROWID`)
  if (sql.exec('SELECT 1 FROM workspace_state s JOIN head h ON s.version=h.version').toArray().length) {
    return
  }
  sql.exec(`DELETE FROM workspace_tiers;
    INSERT OR REPLACE INTO workspace_state(id,version) SELECT id,version FROM head`)
  sql.exec(
    `INSERT INTO workspace_tiers
    SELECT coalesce(p.kind,'cloud'),coalesce(p.node,''),coalesce(p.storage,''),count(*),sum(m.size),sum(iif(m.size>?,m.size,0))
    FROM manifest m LEFT JOIN placements p ON p.hash=m.hash GROUP BY 1,2,3`,
    inline,
  )
}

export function usage(sql: SqlStorage) {
  let files = 0,
    bytes = 0,
    large = 0
  const tiers = []
  for (const row of sql.exec<Tier>('SELECT * FROM workspace_tiers ORDER BY kind,node,storage')) {
    files += row.files
    bytes += row.bytes
    large += row.large
    tiers.push({ kind: row.kind, node: row.node, storage: row.storage, bytes: row.bytes })
  }
  return { files, bytes, large, tiers }
}

export class UsageDelta {
  private readonly tiers = new Map<string, Tier>()

  add(location: Destination, size: number, count: number) {
    const [kind, node, storage] = keys(location)
    const key = JSON.stringify([kind, node, storage])
    const tier = this.tiers.get(key) ?? { kind, node, storage, files: 0, bytes: 0, large: 0 }
    tier.files += count
    tier.bytes += size * count
    if (size > inline) {
      tier.large += size * count
    }
    this.tiers.set(key, tier)
  }

  apply(sql: SqlStorage) {
    for (const { kind, node, storage, files, bytes, large } of this.tiers.values()) {
      if (!files && !bytes && !large) {
        continue
      }
      sql.exec(
        `INSERT INTO workspace_tiers VALUES(?,?,?,?,?,?) ON CONFLICT(kind,node,storage) DO UPDATE SET
        files=files+excluded.files,bytes=bytes+excluded.bytes,large=large+excluded.large`,
        kind,
        node,
        storage,
        files,
        bytes,
        large,
      )
      if (files < 0) {
        sql.exec('DELETE FROM workspace_tiers WHERE kind=? AND node=? AND storage=? AND files=0', kind, node, storage)
      }
    }
  }
}
