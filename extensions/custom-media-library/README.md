# Custom media library

Development preview, not ready for deployment. Never write into native acquisition/tracking tables or modify cloud files.

- Discovers existing 我的媒体库/电影, 电视剧, 动漫 on each bound 115/Quark drive.
- Read-only bounded traversal preserves every video file's ID, parent directory ID, filename, size and hints.
- Uses upstream TMDB providers with exact candidate selection; unknown episodes and ambiguous results remain pending.
- Independent PostgreSQL scan snapshots and per-drive scan jobs. Completed categories commit independently; partial failed categories leave their previous snapshots intact. Advisory lock prevents concurrent scans of the same account and drive.
- Development-only management panel under Settings > Drives, with explicit scan and status.

Still required: automatic scheduling and large-library checkpointing; manual matching and NFO enrichment; merge homepage and detail catalog without exposing custom media to acquisition; Virtual Emby multi-version playback and missing-file handling; integration tests. PATCH_STATUS=development prevents publication.
