# Upstream and enhancement builds

The upstream builder stays independent. The enhanced builder checks out the exact official stable release SHA, applies ordered patches and an additive extension overlay, compiles and tests. It never merges upstream into main.

- PATCH_VERSION: positive integer, for vYYYY.MM.DD-patch.N.
- PATCH_STATUS: development or release-ready. Do not mark ready until actual end-to-end functionality passes.
- extensions/custom-media-library/overlay: additive source copied into upstream build checkout; collisions fail.
- patches/: ordered narrow integration patches, checked by git apply.
- compose.enhanced.yml: future enhanced image override; do not use until released.

The original docker-ghcr.yml is unchanged. Patch conflicts and failed builds block publication. Fixed tags are not intentionally overwritten. To validate locally, run bash scripts/apply-patches.sh /path/to/clean/upstream, then npm ci, npm run build:workflow and npx vitest run packages/workflow/tests/custom-media-library.test.ts inside the upstream checkout.
