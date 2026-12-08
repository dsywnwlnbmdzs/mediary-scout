import type {Pool} from "pg";
import type {CustomLibraryRoot,CustomDirectoryCheckpoint,CustomDirectoryCheckpointSink} from "./scanner.js";

/** Checkpoint rows are separate from all published index and upstream tables.
 * A root fingerprint includes account, drive binding, category and native scopes.
 * Rows expire six hours from generation start, not from last retry. */
export class CustomMediaCheckpointStore implements CustomDirectoryCheckpointSink {
  private fingerprint:string|null=null;
  private startedAt:string|null=null;
  private schemaReady:Promise<void>|undefined;
  constructor(private readonly db:Pick<Pool,"query">,private readonly root:CustomLibraryRoot){}
  private keys(){return [this.root.accountId,this.root.storageId,this.root.directoryId] as const;}
  private async ensureSchema():Promise<void>{
    this.schemaReady??=this.db.query(
      "CREATE TABLE IF NOT EXISTS custom_media_scan_checkpoints ("+
      "account_id text NOT NULL,storage_id text NOT NULL,root_id text NOT NULL,directory_id text NOT NULL,"+
      "fingerprint text NOT NULL,started_at timestamptz NOT NULL,entry jsonb NOT NULL,"+
      "PRIMARY KEY(account_id,storage_id,root_id,directory_id))"
    ).then(()=>undefined).catch(error=>{this.schemaReady=undefined;throw error;});
    await this.schemaReady;
  }
  async open(fingerprint:string):Promise<CustomDirectoryCheckpoint[]> {
    await this.ensureSchema();
    this.fingerprint=fingerprint;
    await this.db.query("DELETE FROM custom_media_scan_checkpoints WHERE account_id=$1 AND storage_id=$2 AND started_at<now()-interval '6 hours'",[this.root.accountId,this.root.storageId]);
    await this.db.query(
      "DELETE FROM custom_media_scan_checkpoints WHERE account_id=$1 AND storage_id=$2 AND root_id=$3 "+
      "AND (fingerprint<>$4 OR started_at<now()-interval '6 hours')",[...this.keys(),fingerprint],
    );
    const result=await this.db.query<{entry:CustomDirectoryCheckpoint;started_at:Date|string}>(
      "SELECT entry,started_at FROM custom_media_scan_checkpoints WHERE account_id=$1 AND storage_id=$2 AND root_id=$3 AND fingerprint=$4",
      [...this.keys(),fingerprint],
    );
    this.startedAt=result.rows.length?new Date(result.rows[0]!.started_at).toISOString():new Date().toISOString();
    return result.rows.map(r=>r.entry);
  }
  async save(entry:CustomDirectoryCheckpoint):Promise<void>{
    if(!this.fingerprint||!this.startedAt||entry.directoryId===this.root.directoryId)throw Error("CUSTOM_MEDIA_CHECKPOINT_NOT_OPEN");
    await this.db.query(
      "INSERT INTO custom_media_scan_checkpoints(account_id,storage_id,root_id,directory_id,fingerprint,started_at,entry) "+
      "VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT(account_id,storage_id,root_id,directory_id) DO UPDATE SET "+
      "fingerprint=EXCLUDED.fingerprint,started_at=EXCLUDED.started_at,entry=EXCLUDED.entry",
      [...this.keys(),entry.directoryId,this.fingerprint,this.startedAt,JSON.stringify(entry)],
    );
  }
  async clear():Promise<void>{
    await this.ensureSchema();
    await this.db.query("DELETE FROM custom_media_scan_checkpoints WHERE account_id=$1 AND storage_id=$2 AND root_id=$3",[...this.keys()]);
    this.fingerprint=null;this.startedAt=null;
  }
}
