# Additional resource providers (patch 9 preview)
 
The resource search extension adds three opt-in providers to the existing CompositeResourceProvider. No default credentials are supplied. The original drives, transfer verification, media library and acquisition behavior remain unchanged.

- RE0/HDHive: administrator supplies an approved OpenAPI application Secret and the user's own OAuth access token. Requests use the task's exact TMDB identity. Only resources explicitly marked already unlocked are retrieved; locked/free-but-not-yet-unlocked items are not automatically unlocked because a server-side atomic zero-point ceiling has not been verified. This initial adapter does not implement OAuth callback or refresh; renew the token manually.
- Nullbr: administrator supplies App ID and API Key. Uses exact TMDB ID, 115 pages (bounded to five per search) and movie/season magnet endpoints. Individual episode magnet queries are not implemented.
- Gying: configure a self-hosted PanSou instance with the gying plugin and personal login. The independent request sets src=plugin and plugins=[gying]. Ordinary PanSou honors its own server configuration; disable gying there if separation is required.
- SeedHub: not yet integrated. The public website was verified, but not a supported resource API or stable public search contract. Do not infer a private endpoint or bypass access controls.

All three settings are off by default and use the existing per-service endpoint, admin-only secret storage, proxy and fail-closed network policy. Each search source can fail independently. Metadata providers use bounded run-scoped caching to avoid repeated requests for alias searches. Only supported resource types pass through the existing URL classifier and transfer workflow.

References: TgtoDrive search sources wiki, https://wiki.tgtodrive.top/wiki/search-sources ; HDHive OpenAPI client examples https://github.com/atpx4869/hdhive-bot ; Nullbr SDK https://github.com/iLay1678/nullbr_python ; PanSou API https://github.com/fish2018/pansou ; gying plugin https://github.com/qhdhao13/pansou-hfm/tree/main/plugin/gying .

Preview image publication is gated by the existing CI and Docker smoke tests. Authorized live-provider verification is still required for real account use.
