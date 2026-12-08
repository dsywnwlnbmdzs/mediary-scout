# Custom media library

Development stage; release gate remains closed pending CI and real-drive verification. All cloud access by this extension is read-only; upstream acquisition/tracking tables are untouched.

- Scan 115 / Quark existing 我的媒体库/电影, 电视剧, 动漫; deterministic metadata matching and individual file/parent directory IDs. Independent PostgreSQL snapshots and scan jobs.
- Account-scoped UI for manual scanning and optional scheduled re-scan, with DB advisory locks, job heartbeat and update hold integration. Reuses prior resolved metadata for unchanged files. Scans currently enumerate all configured directories each time; metadata work is incremental.
- Native library wall merges custom and native titles and offers source filter; custom-only detail is independent and has per-version playback, mixed titles retain original acquisition controls and add a custom source panel.
- Request-local Virtual Emby repository adapter uses upstream catalog, authentication, playback progress, 302 and Quark proxy. Per-file versions retain independent size and parent directory; missing custom file updates only custom snapshot, never native workflow tables. Remote proxy restriction remains upstream behavior.
- Remaining: manual correction of pending entries, NFO enrichment, large-library pagination/checkpointing and live validation, upgrade regression tests and release gating.
