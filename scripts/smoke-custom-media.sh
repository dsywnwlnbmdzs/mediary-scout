#!/usr/bin/env bash
# Run only on disposable GitHub Actions smoke containers; never against a user DB.
set -Eeuo pipefail
# Keep the failing assertion identifiable without logging headers, tokens or bodies.
stage=guard
trap 'rc=$?; printf "SMOKE_FAILED stage=%s line=%s exit=%s\n" "$stage" "$LINENO" "$rc" >&2' ERR
[[ "$CI" == true && "$GITHUB_ACTIONS" == true ]]
docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' smoke-db | grep -Fxq 'POSTGRES_PASSWORD=smoke-only'
docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' smoke-web | grep -Fxq 'MEDIA_TRACK_POSTGRES_URL=postgres://mediatrack:smoke-only@smoke-db:5432/mediatrack'
base=http://127.0.0.1:33000
owner_token=0123456789abcdef0123456789abcdef0123456789abcdef
guest_token=fedcba9876543210fedcba9876543210fedcba9876543210
sql() { docker exec -i smoke-db psql -X -v ON_ERROR_STOP=1 -U mediatrack -d mediatrack "$@"; }
[[ "$(sql -tAc 'SELECT count(*) FROM connected_storages')" == 0 ]]
[[ "$(sql -tAc 'SELECT count(*) FROM tracked_seasons')" == 0 ]]
# Seed only synthetic independent media records in the disposable database.
# Fake accounts contain no cloud credentials; no actual streaming is requested.
python3 - <<'PY' | sql
import json
def q(value):
    return "'" + str(value).replace("'", "''") + "'"
def stmt(table, columns, vals):
    print("INSERT INTO " + table + "(" + ",".join(columns) + ") VALUES (" + ",".join(q(v) for v in vals) + ");")
print("BEGIN;")
now="2026-11-29T00:00:00.000Z"
owner="acct_default"
guest="acct_preview_smoke_guest"
stmt("accounts",["id","username","password_hash","is_owner","created_at"],[guest,"preview_smoke_guest","","false",now])
for aid,sid,provider in [(owner,"smoke115","pan115"),(owner,"smokequark","quark"),(guest,"smokeguest115","pan115")]:
    stmt("connected_storages",["id","account_id","provider","provider_uid","label","payload","root_cid","movies_cid","tv_cid","anime_cid","created_at","status"],[sid,aid,provider,sid,sid,"{}",sid+"_native",sid+"_movies",sid+"_tv",sid+"_anime",now,"active"])
print("INSERT INTO app_settings(key,value) VALUES ('virtual_emby_enabled','1') ON CONFLICT(key) DO UPDATE SET value='1';")
for aid,token in [(owner,"0123456789abcdef"*3),(guest,"fedcba9876543210"*3)]:
    print("INSERT INTO account_settings(account_id,key,value) VALUES ("+q(aid)+",'virtual_emby_token',"+q(token)+") ON CONFLICT(account_id,key) DO UPDATE SET value=EXCLUDED.value;")
def snapshot(aid,sid,kind,tmdb,title,versions):
    rid=sid+"_external_"+kind
    root=dict(accountId=aid,storageId=sid,directoryId=rid,mediaType=kind,name="Smoke library/"+kind)
    media=dict(id="tmdb_"+("movie" if kind=="movie" else "tv")+"_"+str(tmdb),tmdbId=tmdb,type=kind,title=title,originalTitle=title,year=2024,aliases=[],posterPath="/smoke-fixture.jpg",overview="Disposable synthetic fixture")
    seasons=[] if kind=="movie" else [dict(seasonNumber=1,totalEpisodes=2,latestAiredEpisode=2)]
    files=[]; resolutions=[]
    for fid,size,ep in versions:
        name=fid+".mkv"
        files.append(dict(fileId=fid,directoryId=rid+"_"+fid,path=title+"/"+name,name=name,sizeBytes=size,titleHint=title,yearHint=2024,tmdbIdHint=tmdb,seasonNumber=1,episodeNumber=ep,quality="2160P"))
        resolutions.append(dict(fileId=fid,status="matched",details=dict(title=media,seasons=seasons)))
    if (sid,kind) in [("smoke115","movie"),("smokequark","anime")]:
        fid="local_"+sid
        name="PreviewLocalClip."+sid+".4K.mkv"
        files.append(dict(fileId=fid,directoryId=rid+"_local",path="春晚/2026/"+name,name=name,sizeBytes=12345,titleHint="春晚",yearHint=None,tmdbIdHint=None,seasonNumber=None,episodeNumber=None,quality="4K"))
        resolutions.append(dict(fileId=fid,status="pending",reason="no_match"))
    data=dict(root=root,scannedAt=now,directories=len(files)+1,files=files,resolutions=resolutions)
    stmt("custom_media_library_snapshots",["account_id","storage_id","directory_id","media_type","scanned_at","snapshot"],[aid,sid,rid,kind,now,json.dumps(data,ensure_ascii=False)])
snapshot(owner,"smoke115","movie",900001,"PreviewSmokeMovie",[("movie115a",11000,1),("movie115b",22000,1)])
snapshot(owner,"smokequark","movie",900001,"PreviewSmokeMovie",[("moviequark",33000,1)])
snapshot(owner,"smoke115","tv",900002,"PreviewSmokeSeries",[("series1",44000,1),("series2",55000,2)])
snapshot(owner,"smokequark","anime",900003,"PreviewSmokeAnime",[("anime1",66000,1)])
snapshot(guest,"smokeguest115","movie",900004,"PreviewSmokeGuest",[("guestmovie",77000,1)])
print("COMMIT;")
PY

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
web_get() { curl -fsS --max-time 90 "$base$1" -o "$2"; }
emby_get() {
  local token=$1 path=$2
  shift 2
  curl -fsS --max-time 45 -H "X-Emby-Token: $token" "$@" "$base/emby/$path"
}
stage=web_library
echo "SMOKE_STAGE=$stage"
web_get '/?tab=library' "$tmp/home.html"
grep -Fq 'PreviewSmokeMovie' "$tmp/home.html"
grep -Fq 'PreviewSmokeSeries' "$tmp/home.html"
grep -Fq 'PreviewSmokeAnime' "$tmp/home.html"
if grep -Fq 'PreviewSmokeGuest' "$tmp/home.html"; then
  echo "Guest item leaked to owner library" >&2; exit 1
fi
stage=web_detail
echo "SMOKE_STAGE=$stage"
web_get '/show/900001?from=library&t=movie' "$tmp/detail.html"
grep -Fq 'PreviewSmokeMovie' "$tmp/detail.html"
grep -Fq 'movie115a.mkv' "$tmp/detail.html"
grep -Fq 'movie115b.mkv' "$tmp/detail.html"
grep -Fq 'moviequark.mkv' "$tmp/detail.html"
grep -Fq '播放此版本' "$tmp/detail.html"
stage=emby_catalog
echo "SMOKE_STAGE=$stage"
emby_get "$owner_token" 'Items/Counts' | jq -e '.MovieCount==1 and .SeriesCount==2 and .EpisodeCount==3' >/dev/null
emby_get "$owner_token" 'Items?Ids=mov_900001' > "$tmp/movie.json"
jq -e '.TotalRecordCount==1 and .Items[0].Name=="PreviewSmokeMovie" and (.Items[0].MediaSources|map(.Size)|sort)==[11000,22000,33000] and (.Items[0].MediaSources|map(.Id)|unique|length)==3 and (.Items[0].MediaSources|all(.[];.DirectStreamUrl|contains("MediaSourceId=")))' "$tmp/movie.json" >/dev/null
emby_get "$owner_token" 'Items?Ids=mov_900001' -H 'CF-Ray: smoke-remote' > "$tmp/remote.json"
jq -e '.TotalRecordCount==1 and (.Items[0].MediaSources|map(.Size)|sort)==[11000,22000]' "$tmp/remote.json" >/dev/null
emby_get "$guest_token" 'Items?Ids=mov_900001,mov_900004' | jq -e '.TotalRecordCount==1 and .Items[0].Name=="PreviewSmokeGuest"' >/dev/null
emby_get "$owner_token" 'Items?Ids=mov_900004' | jq -e '.TotalRecordCount==0' >/dev/null
# Simulate an independently marked missing file and ensure the remaining versions
# are still advertised. This direct SQL write intentionally bypasses the application
# invalidation hooks. It must become visible within the 20s catalog TTL plus a small
# scheduling margin. Normal application writes are separately tested for immediate
# invalidation. This does not delete a remote file.
stage=external_sql_cache_expiry
echo "SMOKE_STAGE=$stage"
sql -c "UPDATE custom_media_library_snapshots SET snapshot=jsonb_set(snapshot,'{missingFileIds}','[\"movie115a\"]'::jsonb) WHERE account_id='acct_default' AND storage_id='smoke115' AND media_type='movie'" >/dev/null
deadline=$((SECONDS+25))
while :; do
  # Preserve HTTP and JSON failures as hard failures, rather than treating them
  # as ordinary stale catalog results.
  emby_get "$owner_token" 'Items?Ids=mov_900001' > "$tmp/after-missing.json"
  jq -e '.TotalRecordCount==1 and .Items[0].Name=="PreviewSmokeMovie"' "$tmp/after-missing.json" >/dev/null
  if jq -e '(.Items[0].MediaSources|map(.Size)|sort)==[22000,33000]' "$tmp/after-missing.json" >/dev/null; then
    break
  fi
  # Only the exact old cached response is permitted while waiting for expiry.
  jq -e '(.Items[0].MediaSources|map(.Size)|sort)==[11000,22000,33000]' "$tmp/after-missing.json" >/dev/null
  [[ "$SECONDS" -lt "$deadline" ]]
  sleep 1
done
echo "SMOKE_CACHE_EXPIRY_OK"
[[ "$(sql -tAc 'SELECT (SELECT count(*) FROM tracked_seasons)+(SELECT count(*) FROM workflow_runs)+(SELECT count(*) FROM episode_copies)')" == 0 ]]
stage=local_media
echo "SMOKE_STAGE=$stage"
web_get '/?tab=library&type=other&otherq=PreviewLocalClip' "$tmp/other.html"
grep -Fq 'PreviewLocalClip.smoke115' "$tmp/other.html"
grep -Fq 'PreviewLocalClip.smokequark' "$tmp/other.html"
emby_get "$owner_token" 'Items?ParentId=lib_other&Recursive=true&IncludeItemTypes=Video' > "$tmp/other.json"
jq -e '.TotalRecordCount==2 and all(.Items[];(.Id|startswith("local_")) and .ProviderIds=={} and (.MediaSources|length)==1)' "$tmp/other.json" >/dev/null
local_id=$(jq -r '.Items[]|select(.Name|contains("smoke115"))|.Id' "$tmp/other.json")
emby_get "$owner_token" 'Items?ParentId=lib_other&Recursive=true&IncludeItemTypes=Video' -H 'CF-Ray: smoke-remote' | jq -e '.TotalRecordCount==1 and (.Items[0].Name|contains("smoke115"))' >/dev/null
emby_get "$guest_token" "Items?Ids=$local_id" | jq -e '.TotalRecordCount==0' >/dev/null
stage=local_progress_immediate_invalidation
echo "SMOKE_STAGE=$stage"
emby_get "$owner_token" 'Sessions/Playing/Progress' -X POST -H 'Content-Type: application/json' --data "{\"ItemId\":\"$local_id\",\"PositionTicks\":120000000,\"RunTimeTicks\":1000000000}" >/dev/null
emby_get "$owner_token" "Items?Ids=$local_id" | jq -e '.Items[0].UserData.PlaybackPositionTicks==120000000' >/dev/null
[[ "$(sql -tAc 'SELECT count(*) FROM custom_media_local_progress')" == 1 ]]
# Optional third-party services are disabled on a fresh database. Image routes
# must never redirect to an external server when the online service is off.
stage=artwork
echo "SMOKE_STAGE=$stage"
web_get '/settings?tab=privacy' "$tmp/privacy.html"
grep -Fq '第三方服务与隐私' "$tmp/privacy.html"
image_status=$(curl -sS --max-time 20 -o "$tmp/image.out" -D "$tmp/image.headers" -w '%{http_code}' "$base/emby/Items/mov_900001/Images/Primary")
[[ "$image_status" == 404 ]]
! grep -qi '^location:' "$tmp/image.headers"
sql -c "INSERT INTO custom_media_artwork_cache(cache_key,body,mime,etag,bytes) VALUES ('w500/smoke-fixture.jpg',decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=','base64'),'image/png','smoke-etag',68)" >/dev/null
image_status=$(curl -sS --max-time 20 -o "$tmp/image.out" -D "$tmp/image.headers" -w '%{http_code}' "$base/emby/Items/mov_900001/Images/Primary")
[[ "$image_status" == 200 ]]
grep -qi '^content-type: image/png' "$tmp/image.headers"
! grep -qi '^location:' "$tmp/image.headers"
# With connected drives and every optional service disabled, no model is built.
stage=idle_workflows
echo "SMOKE_STAGE=$stage"
web_get '/api/workflows/run-next' "$tmp/idle.json"
jq -e '.status=="idle"' "$tmp/idle.json" >/dev/null
web_get '/api/workflows/run-type3?force=1' "$tmp/patrol.json"
jq -e '.skipped=="llm_not_configured" and (.outcomes|length)==0' "$tmp/patrol.json" >/dev/null
[[ "$(sql -tAc 'SELECT count(*) FROM workflow_runs')" == 0 ]]
docker logs smoke-web > "$tmp/web.log" 2>&1
! grep -Fq '[background-worker] drain failed: 未配置 AI 模型' "$tmp/web.log"
echo 'CUSTOM_MEDIA_END_TO_END_OK'
