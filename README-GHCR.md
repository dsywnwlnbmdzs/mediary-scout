# Mediary Scout GHCR distribution

Independent Docker image distribution for [Mediary Scout](https://github.com/fancydirty/mediary-scout). These images are not official upstream images.

## Builds

The [Build upstream Docker images workflow](../../actions/workflows/docker-ghcr.yml) checks the latest stable upstream release daily (03:23 UTC). It checks out the same upstream commit for AMD64 and ARM64, builds on native Linux runners, checks the real PostgreSQL-backed health endpoint and BUILD_COMMIT, then publishes a multi-platform version tag and latest (if still current). It skips already published stable versions. Run it manually to request a particular stable version or force a rebuild. The fork's source is left unchanged; downstream patches require an explicit change to the build source.

The workflow uses the built-in GITHUB_TOKEN with job-specific package permissions. Enable Actions in this fork if needed; the newly created GHCR package may default to private. Change only this package to public if anonymous pulls are desired.

Images:
- ghcr.io/dsywnwlnbmdzs/mediary-scout:v2026.11.29
- ghcr.io/dsywnwlnbmdzs/mediary-scout:latest

## Deployment

After the image has successfully published, use Docker Compose >= 2.24.4 and the upstream Compose file from the matching release:

```sh
sudo git -c http.proxy=http://10.10.100.253:7890 clone --branch v2026.11.29 --depth 1 https://github.com/fancydirty/mediary-scout.git /opt/mediary-scout
cd /opt/mediary-scout
sudo curl -fL -x http://10.10.100.253:7890 https://raw.githubusercontent.com/dsywnwlnbmdzs/mediary-scout/main/compose.ghcr.yml -o compose.ghcr.yml
sudo sh -c 'umask 077; if [ ! -e .env ]; then printf "WEB_PORT=3030\nMEDIARY_IMAGE_TAG=v2026.11.29\n" > .env; fi'
sudo docker compose -f docker-compose.yml -f compose.ghcr.yml config -q
sudo docker compose -f docker-compose.yml -f compose.ghcr.yml pull web postgres pansou
sudo docker compose -f docker-compose.yml -f compose.ghcr.yml up -d --no-build --pull never web
sudo docker compose -f docker-compose.yml -f compose.ghcr.yml ps
curl --noproxy '*' -fsS http://127.0.0.1:3030/api/health
```

The daemon needs registry access; curl/git proxy settings alone do not proxy Docker pulls. Use a proxy-aware OCI downloader if needed, without restarting Docker. Do not start the upstream source updater or Cloudflare tunnel for the initial deployment. When updating, use matching upstream Compose and version tags, and preserve database volumes. Retain the old media backups until the migration is verified.

Staging tags are retained to support rerunning failed jobs; they can be pruned separately. No automatic server-side deployment is enabled.
