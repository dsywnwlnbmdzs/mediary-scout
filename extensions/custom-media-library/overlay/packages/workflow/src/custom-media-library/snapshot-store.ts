import type { Pool } from "pg";
import type { CustomLibraryRoot, CustomLibrarySnapshot } from "./scanner.js";

/** Own table only. No mutations to native acquisition or tracking records. */
export class CustomMediaSnapshotStore {
  private schemaReady: Promise<void> | undefined;
  constructor(private readonly pool: Pool) {}
  async ensureSchema(): Promise<void> {
    this.schemaReady ??= this.initSchema().catch(error => { this.schemaReady = undefined; throw error; });
    await this.schemaReady;
  }
  private async initSchema(): Promise<void> {
    await this.pool.query(
      "CREATE TABLE IF NOT EXISTS custom_media_library_snapshots (" +
      "account_id text NOT NULL, storage_id text NOT NULL, directory_id text NOT NULL, " +
      "media_type text NOT NULL CHECK (media_type IN ('movie','tv','anime')), " +
      "scanned_at timestamptz NOT NULL, snapshot jsonb NOT NULL, " +
      "PRIMARY KEY (account_id, storage_id, directory_id))",
    );
  }
  async save(snapshot: CustomLibrarySnapshot): Promise<boolean> {
    const { root } = snapshot;
    if (!root.accountId || !root.storageId || !root.directoryId || !Number.isFinite(Date.parse(snapshot.scannedAt))) {
      throw new Error("CUSTOM_MEDIA_INVALID_SNAPSHOT");
    }
    await this.ensureSchema();
    const result = await this.pool.query(
      "INSERT INTO custom_media_library_snapshots (account_id,storage_id,directory_id,media_type,scanned_at,snapshot) " +
      "VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT (account_id,storage_id,directory_id) DO UPDATE SET " +
      "media_type=EXCLUDED.media_type,scanned_at=EXCLUDED.scanned_at,snapshot=EXCLUDED.snapshot " +
      "WHERE custom_media_library_snapshots.scanned_at < EXCLUDED.scanned_at",
      [root.accountId,root.storageId,root.directoryId,root.mediaType,snapshot.scannedAt,JSON.stringify(snapshot)],
    );
    return result.rowCount === 1;
  }
  async get(root: Pick<CustomLibraryRoot, "accountId" | "storageId" | "directoryId">): Promise<CustomLibrarySnapshot | null> {
    await this.ensureSchema();
    const result = await this.pool.query<{snapshot: CustomLibrarySnapshot}>(
      "SELECT snapshot FROM custom_media_library_snapshots WHERE account_id=$1 AND storage_id=$2 AND directory_id=$3",
      [root.accountId,root.storageId,root.directoryId],
    );
    return result.rows[0]?.snapshot ?? null;
  }
  async list(accountId: string): Promise<CustomLibrarySnapshot[]> {
    if (!accountId) throw new Error("CUSTOM_MEDIA_ACCOUNT_REQUIRED");
    await this.ensureSchema();
    const result = await this.pool.query<{snapshot: CustomLibrarySnapshot}>(
      "SELECT snapshot FROM custom_media_library_snapshots WHERE account_id=$1 ORDER BY storage_id,directory_id",
      [accountId],
    );
    return result.rows.map(row => row.snapshot);
  }
}
