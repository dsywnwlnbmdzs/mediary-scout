#!/usr/bin/env bash
set -Eeuo pipefail
PATCH_REPO="$(cd "$(dirname "$0")/.." && pwd)"
UPSTREAM="$(cd "${1:?usage: apply-patches.sh UPSTREAM_CHECKOUT}" && pwd)"
[[ "$UPSTREAM" != "$PATCH_REPO" ]]
cd "$UPSTREAM"
[[ "$(git rev-parse --show-toplevel)" == "$UPSTREAM" ]]
[[ -z "$(git status --porcelain)" ]] || { echo "Upstream checkout is not clean" >&2; exit 1; }
shopt -s nullglob
export LC_ALL=C
patches=("$PATCH_REPO"/patches/*.patch)
[[ "${#patches[@]}" -gt 0 ]]
for patch in "${patches[@]}"; do
  echo "Checking $(basename "$patch")"
  git apply --check "$patch"
  git apply "$patch"
done
for overlay in "$PATCH_REPO"/extensions/*/overlay; do
  while IFS= read -r -d '' file; do
    relative="${file#"$overlay"/}"
    [[ ! -e "$relative" && ! -L "$relative" ]] || { echo "Overlay collision: $relative" >&2; exit 1; }
    mkdir -p "$(dirname "$relative")"
    cp "$file" "$relative"
  done < <(find "$overlay" -type f -print0)
done
git diff --check
printf 'Upstream commit: %s\n' "$(git rev-parse HEAD)"
git status --short
