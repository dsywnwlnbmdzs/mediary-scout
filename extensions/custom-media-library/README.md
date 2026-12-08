# Custom media library

Development stage; release gate remains closed until integration tests pass. Extension cloud access is read-only; native acquisition and tracking tables are untouched.

- Scans existing 115 / Quark 我的媒体库/电影, 电视剧, 动漫 with strict complete directory pagination. Independent PostgreSQL snapshots, scan jobs and optional per-drive schedules. Metadata work is incremental; each scan re-enumerates the directory inventory.
- Verifies TMDB candidates and episodes, retains every physical version. Review list supports search, pagination and manual TMDB/season/episode correction; corrections persist on later scans of the same file ID.
- Native library wall, source filters, dedicated custom title detail, original Virtual Emby playback and multiple versions, 115 302, Quark LAN proxy, subtitle lookup and playback progress. Missing files change only the independent snapshot.
- Remaining validation: actual bound drive behavior, NFO enrichment, large-library checkpointing, client compatibility and upgrade regression tests. PATCH_STATUS=development prevents publishing until release-ready.
