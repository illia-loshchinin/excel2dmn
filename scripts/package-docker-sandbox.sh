#!/bin/sh
# Package the image built and smoke-tested in this checkout. Does not publish.
set -eu
[ "$#" -eq 1 ] || { printf 'Usage: %s <new-output-directory>\n' "$0" >&2; exit 1; }
image_id=$(docker image inspect --format '{{.Id}}' excel2dmn:local)
platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' excel2dmn:local)
case "$platform" in linux/amd64|linux/arm64) ;; *) printf 'Unsupported image platform\n' >&2; exit 1 ;; esac
printf '%s\n' "$image_id" | grep -Eq '^sha256:[0-9a-f]{64}$'
[ -s THIRD-PARTY-NOTICES.txt ] || { printf 'Run npm run licenses:notices first.\n' >&2; exit 1; }
umask 077
dist=$1
mkdir -- "$dist"
docker image save --output "$dist/excel2dmn-image.tar" "$image_id"
printf '%s\n' "$image_id" > "$dist/image-id.txt"
printf '%s\n' "$platform" > "$dist/platform.txt"
git rev-parse HEAD > "$dist/source-commit.txt"
printf 'EXCEL2DMN_SANDBOX_IMAGE=%s\n' "$image_id" > "$dist/.env"
mkdir -- "$dist/output"
printf 'Converted DMN files are placed in new run.* directories here.\n' > "$dist/output/README.txt"
cp compose.yaml sandbox.config.json excel2dmn-sandbox.sh excel2dmn-sandbox.ps1 "$dist/"
cp scripts/docker-convert.sh scripts/docker-convert.ps1 LICENSE THIRD-PARTY-NOTICES.txt "$dist/"
cp docs/DOCKER-SANDBOX.md "$dist/README.md"
(
    cd -- "$dist"
    sha256sum .env compose.yaml sandbox.config.json excel2dmn-sandbox.sh excel2dmn-sandbox.ps1 output/README.txt excel2dmn-image.tar image-id.txt platform.txt source-commit.txt docker-convert.sh docker-convert.ps1 README.md LICENSE THIRD-PARTY-NOTICES.txt > SHA256SUMS
)
