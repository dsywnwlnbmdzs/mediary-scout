# Custom media library

Development stage; not yet a deployable enhancement. Never write into native acquisition/tracking tables or modify cloud files.

- Read-only discovery of existing 我的媒体库/电影, 电视剧, 动漫 on each bound drive.
- Bounded scan retains actual file ID, parent directory ID, path, size and filename hints; every file is an independent version.
- Exact metadata candidate matching; unknown episodes and ambiguous matches stay pending.
- Completed snapshots can be stored independently in PostgreSQL; incomplete scans must not replace them.

Remaining integration: account-scoped drive adapter and directory selection; scan jobs; TMDB lookup and manual corrections; homepage/details and Virtual Emby catalog; missing-file handling and integration tests. PATCH_STATUS=development blocks publication. Do not deploy yet.
