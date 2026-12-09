# Custom media library

Independent read-only extension for existing 115 / Quark 我的媒体库/电影、电视剧、动漫. No STRM import or generation; the cloud file inventory is authoritative. Native acquisition folders and workflow tables are unchanged.

- Complete paginated listings, conservative duplicate/count validation, separate per-drive scan jobs and optional schedules, persisted per-directory checkpoints (six-hour window). Resume refreshes the category root; resumed results cannot remove prior unseen files. Empty formerly populated categories need confirmation in a fresh scan at least five minutes later.
- Quark prefers 200-entry pages, restarting with 50 when capped. 115 uses the existing cookie client and pacing rather than assuming the open-platform recursive endpoint works with cookies.
- Existing matched metadata is reused, and manual TMDB / episode corrections persist for stable file IDs. Native library wall, custom detail and virtual Emby support all distinct physical versions; 115 302 and Quark LAN proxy remain upstream behavior.

Each scheduled scan still enumerates directory inventory to detect changes; this is incremental metadata matching and resumable traversal, not a provider change-event feed. There is no cloud-side write operation. Actual account API behavior and client playback must be verified in deployment. Build publication is gated by PATCH_STATUS and CI.

## Retrying metadata

The library settings offer a separate retry of pending files, using only persisted paths and file IDs. This updates unresolved metadata without another cloud traversal, leaves prior matches and missing-file flags intact, and preserves the inventory timestamp. Naming compatibility covers tmdb/tmdbid markers in braces or brackets, collection folders, bilingual names and numeric movie titles. Independent nested TV identifiers require verified season metadata.

### Other videos and version labels

Unresolved files remain in an independent, read-only Other library (web and virtual Emby), preserving drive/category/folder hierarchy and a stable account-scoped physical-file identity. No fabricated TMDB ID, no synthetic native tasks. Matched files leave Other automatically. Local progress is stored separately; transfer of old progress to a later matched TMDB item is not yet implemented. Remote proxy policy is unchanged. Version labels are derived from filenames only, without video probing. Custom artwork, custom descriptions, and per-folder scraper settings are out of scope.

### Per-service outbound proxy

The owner-only Third-party Services page stores one optional HTTP/HTTPS forward proxy (optional basic authentication) and an independent `useProxy` flag for every service. Defaults and old records are direct; enabling a proxied service requires a configured proxy. A disabled service cannot dispatch; proxy failure or missing configuration cannot silently fall back to direct. The per-request dispatcher also isolates direct service requests from legacy global environment proxy settings. Resetting a service restores its preset, disables it and clears its proxy flag. Cloud-drive access/streaming and manual Docker downloads remain outside the optional-service policy. SOCKS proxies are not supported by this setting.

The optional-service proxy never configures the global fetch dispatcher. The authenticated 115 redirect returns the original signed Location unchanged; neither resolving media download links nor serving Quark LAN streams uses the optional-service proxy settings. Legacy container HTTP proxy environment variables retain their existing independent behavior. Regression coverage includes native and custom 115 files, unrecognized files, local Quark streams, and remote Quark filtering with a deliberately failing optional proxy.

### Patch 7 — OpenAI Responses and offline configuration

AI model settings now select Chat Completions (legacy default) or native OpenAI Responses API, optional reasoning effort, and explicit response storage (off by default). Responses uses the pinned AI SDK 6 provider 3.0.69 and the same opt-in transport and proxy as Chat Completions. Existing provider settings retain their protocol; resetting restores the disabled author preset. Official GPT-6 Luna Chat Completions is restricted to reasoning none. Form validation returns inline messages; disabled AI pauses acquisition and AI patrol without claiming tasks. Independent custom media scans and playback remain unchanged.

### Patch 8 — Acquisition progress and staged-file protection

Automatic TV/anime tasks preserve unresolved staged media when coverage is incomplete and do not learn a negative resource memory from unconfirmed transfers. Progress uses confirmed coverage and completed tool results rather than an estimated phase percentage. Notifications distinguish transferred-but-unconfirmed files, unsuccessful transfers, unselected candidates, and empty searches. The independent custom media library remains read-only and excluded from acquisition; media streaming and redirect logic is unchanged. Memory reflection is bounded to 90 seconds.

### Patch 9 — Additional resource search sources

Adds opt-in RE0/HDHive, Nullbr and self-hosted PanSou gying search adapters. All are disabled by default, use the administrator-only external service settings and per-service proxy policy, and feed the existing candidate merge, transfer and verification workflow. RE0 uses manually configured OAuth credentials and retrieves only already-unlocked resources. Nullbr uses the task TMDB ID. SeedHub and OAuth renewal are not implemented. See [resource source configuration](RESOURCE-SOURCES.md). Live provider behavior requires authorized account verification; publication remains gated by preview CI and image smoke tests.

### Patch 10 — RE0 OAuth account binding

RE0 adds owner-only application setup, browser authorization, single-use callback state, token exchange, on-use refresh, explicit account/points check, and local unlink. Credentials and refresh tokens stay server-side. Only the configured same-origin callback can complete binding. Changing application identity clears prior user tokens. Existing manual tokens remain supported. All requests use the existing opt-in proxy boundary; no automatic spending. No third-party application credentials are bundled. Single-process token rotation is serialized with administrator saves. See [configuration](RESOURCE-SOURCES.md).
