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
  async save(snapshot: CustomLibrarySnapshot,db:Pick<Pool,"query">=this.pool): Promise<boolean> {
    const { root } = snapshot;
    if (!root.accountId || !root.storageId || !root.directoryId || !Number.isFinite(Date.parse(snapshot.scannedAt))) {
      throw new Error("CUSTOM_MEDIA_INVALID_SNAPSHOT");
    }
    await this.ensureSchema();
    const result = await db.query(
      "INSERT INTO custom_media_library_snapshots (account_id,storage_id,directory_id,media_type,scanned_at,snapshot) " +
      "VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT (account_id,storage_id,directory_id) DO UPDATE SET " +
      "media_type=EXCLUDED.media_type,scanned_at=EXCLUDED.scanned_at,snapshot=EXCLUDED.snapshot " +
      "WHERE custom_media_library_snapshots.scanned_at < EXCLUDED.scanned_at",
      [root.accountId,root.storageId,root.directoryId,root.mediaType,snapshot.scannedAt,JSON.stringify(snapshot)],
    );
    return result.rowCount === 1;
  }
  /** Only after a verified new category was saved. Never mutate the drive, and
   * never remove another category or account's index. */
  async pruneSupersededRoot(root:CustomLibraryRoot,db:Pick<Pool,"query">=this.pool):Promise<void> {
    await this.ensureSchema();
    await db.query("DELETE FROM custom_media_library_snapshots WHERE account_id=$1 AND storage_id=$2 AND media_type=$3 AND directory_id<>$4",
      [root.accountId,root.storageId,root.mediaType,root.directoryId]);
  }
  async get(root: Pick<CustomLibraryRoot, "accountId" | "storageId" | "directoryId">): Promise<CustomLibrarySnapshot | null> {
    await this.ensureSchema();
    const result = await this.pool.query<{snapshot: CustomLibrarySnapshot}>(
      "SELECT snapshot FROM custom_media_library_snapshots WHERE account_id=$1 AND storage_id=$2 AND directory_id=$3",
      [root.accountId,root.storageId,root.directoryId],
    );
    return result.rows[0]?.snapshot ?? null;
  }
  /** Re-identification updates only pending file metadata. It does not change
   * scan time, root membership, missing flags, or any previously matched row.
   * The caller holds the same per-drive advisory lock as scan/manual matching. */
  async refreshPending(snapshot:CustomLibrarySnapshot,db:Pick<Pool,"query">=this.pool):Promise<boolean> {
    const root=snapshot.root;
    const files=snapshot.files;
    const resolutions=snapshot.resolutions??[];
    const ids=new Set(files.map(f=>f.fileId));
    if(!files.length)return true;
    if(ids.size!==files.length||resolutions.length!==files.length||
      new Set(resolutions.map(r=>r.fileId)).size!==ids.size||resolutions.some(r=>!ids.has(r.fileId))){
      throw Error("CUSTOM_MEDIA_INVALID_PENDING_REFRESH");
    }
    await this.ensureSchema();
    const result=await db.query(
      "UPDATE custom_media_library_snapshots s SET snapshot=jsonb_set(jsonb_set(s.snapshot,'{files}', "+
      "(SELECT COALESCE(jsonb_agg(COALESCE(n.value,f.value) ORDER BY f.ord),'[]'::jsonb) "+
      "FROM jsonb_array_elements(s.snapshot->'files') WITH ORDINALITY f(value,ord) "+
      "LEFT JOIN jsonb_array_elements($4::jsonb) n(value) ON n.value->>'fileId'=f.value->>'fileId'),true), "+
      "'{resolutions}', COALESCE((SELECT jsonb_agg(r.value) FROM jsonb_array_elements(COALESCE(s.snapshot->'resolutions','[]'::jsonb)) r(value) "+
      "WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements($5::jsonb) n(value) WHERE n.value->>'fileId'=r.value->>'fileId')),'[]'::jsonb) || $5::jsonb,true) "+
      "WHERE s.account_id=$1 AND s.storage_id=$2 AND s.directory_id=$3 AND s.scanned_at=$6::timestamptz "+
      "AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(s.snapshot->'resolutions','[]'::jsonb)) r(value) "+
      "JOIN jsonb_array_elements($5::jsonb) n(value) ON n.value->>'fileId'=r.value->>'fileId' WHERE r.value->>'status'='matched') "+
      "AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements($4::jsonb) n(value) WHERE NOT EXISTS "+
      "(SELECT 1 FROM jsonb_array_elements(s.snapshot->'files') f(value) WHERE f.value->>'fileId'=n.value->>'fileId'))",
      [root.accountId,root.storageId,root.directoryId,JSON.stringify(files),JSON.stringify(resolutions),snapshot.scannedAt],
    );
    return result.rowCount===1;
  }
  /** Atomically replace one verified resolution, without replacing the rest of
   * the snapshot. Caller holds the per-drive scan lock and has verified TMDB. */
  async setManualResolution(root:Pick<CustomLibraryRoot,"accountId"|"storageId"|"directoryId">,resolution:Extract<import("./resolve.js").CustomMediaResolution,{status:"matched"}>,db:Pick<Pool,"query">=this.pool):Promise<boolean> {
    if(resolution.source!=="manual")throw Error("CUSTOM_MEDIA_MANUAL_SOURCE_REQUIRED");
    await this.ensureSchema();
    const result=await db.query(
      "UPDATE custom_media_library_snapshots s SET snapshot=jsonb_set(s.snapshot,'{resolutions}', "+
      "COALESCE((SELECT jsonb_agg(r.value) FROM jsonb_array_elements(COALESCE(s.snapshot->'resolutions','[]'::jsonb)) r(value) "+
      "WHERE r.value->>'fileId'<>$4),'[]'::jsonb) || $5::jsonb,true) "+
      "WHERE account_id=$1 AND storage_id=$2 AND directory_id=$3 "+
      "AND s.snapshot->'files' @> jsonb_build_array(jsonb_build_object('fileId',$4::text)) "+
      "AND NOT COALESCE((s.snapshot->'missingFileIds') ? $4,false)",
      [root.accountId,root.storageId,root.directoryId,resolution.fileId,JSON.stringify([resolution])],
    );
    return result.rowCount===1;
  }
  /** Mark only an indexed physical file missing. This is never a drive deletion. */
  async markFileMissing(root: Pick<CustomLibraryRoot,"accountId"|"storageId"|"directoryId">, fileId: string): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      "UPDATE custom_media_library_snapshots SET snapshot=jsonb_set(snapshot,'{missingFileIds}'," +
      "COALESCE(snapshot->'missingFileIds','[]'::jsonb) || to_jsonb($4::text),true) " +
      "WHERE account_id=$1 AND storage_id=$2 AND directory_id=$3 " +
      "AND snapshot->'files' @> jsonb_build_array(jsonb_build_object('fileId',$4::text)) " +
      "AND NOT COALESCE((snapshot->'missingFileIds') ? $4,false)",
      [root.accountId,root.storageId,root.directoryId,fileId],
    );
  }
  /** Artwork is public in upstream Emby for clients that omit auth. Return only
   * a public TMDB title's artwork, never a drive credential or file path. */
  async findArtwork(tmdbId:number, type:"movie"|"tv"|"anime"):Promise<import("../domain.js").MediaTitle|null> {
    await this.ensureSchema();
    const result=await this.pool.query<{title:import("../domain.js").MediaTitle}>(
      "SELECT r.value->'details'->'title' AS title FROM custom_media_library_snapshots s " +
      "JOIN connected_storages d ON d.id=s.storage_id AND d.account_id=s.account_id AND d.status='active' " +
      "CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.snapshot->'resolutions','[]'::jsonb)) r(value) " +
      "WHERE r.value->>'status'='matched' AND r.value->'details'->'title'->>'tmdbId'=$1 " +
      "AND r.value->'details'->'title'->>'type'=$2 " +
      "AND NOT COALESCE((s.snapshot->'missingFileIds') ? (r.value->>'fileId'),false) LIMIT 1",
      [String(tmdbId),type],
    );
    return result.rows[0]?.title??null;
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
