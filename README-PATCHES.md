# Upstream and enhancement builds

The upstream builder stays independent. The enhanced builder checks out the exact official stable release SHA, applies ordered patches and an additive extension overlay, compiles and tests. It never merges upstream into main.

- PATCH_VERSION: positive integer, for vYYYY.MM.DD-patch.N.
- PATCH_STATUS: development (test only), preview-ready (publish only the separate preview channel after full CI), or release-ready (publish enhanced after live acceptance).
- extensions/custom-media-library/overlay: additive source copied into upstream build checkout; collisions fail.
- patches/: ordered narrow integration patches, checked by git apply.
- compose.enhanced.yml: enhanced image override. Use MEDIARY_ENHANCED_TAG=vYYYY.MM.DD-patch.N-preview explicitly for live testing; no automatic production upgrade.

The original docker-ghcr.yml is unchanged. Patch conflicts and failed builds block publication. Fixed tags are not intentionally overwritten. To validate locally, run bash scripts/apply-patches.sh /path/to/clean/upstream, then npm ci, npm run build:workflow and npx vitest run packages/workflow/tests/custom-media-library.test.ts inside the upstream checkout.

Preview builds have immutable `vYYYY.MM.DD-patch.N-preview` tags and an `enhanced-preview` moving alias. Neither `latest` nor `enhanced` is modified by preview publication. The full patched-source CI, both architecture builds, database health, and live settings render must pass. Preview publication does not certify real-drive or player compatibility.

The disposable Docker integration harness `scripts/smoke-custom-media.sh` checks the rendered homepage and detail page, independent movie/TV/anime catalog, multiple versions, remote proxy filtering, account isolation, missing-file handling, and that no upstream acquisition rows were created. It is restricted to CI test containers, uses synthetic records, and never needs real cloud credentials. Future enhanced builds execute it before pushing. The `Verify published preview` workflow also validates the first published immutable preview without rebuilding or changing the tag. Actual provider streaming remains a separate live acceptance step.
