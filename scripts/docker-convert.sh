#!/bin/sh
set -eu

fail() { printf 'error: %s\n' "$*" >&2; exit 1; }

[ "$#" -ge 1 ] && [ "$#" -le 2 ] || fail "Usage: $0 <input.xlsx> [camunda7|camunda8]"
input=$1
platform=${2:-camunda7}
case $platform in
    camunda7|camunda8) ;;
    *) fail "Platform must be camunda7 or camunda8." ;;
esac
case $input in
    /*) ;;
    *) input=$PWD/$input ;;
esac
case $input in
    *.[xX][lL][sS][xX]) ;;
    *) fail "Input must be an .xlsx file." ;;
esac
[ -f "$input" ] && [ -r "$input" ] && [ ! -L "$input" ] ||
    fail "Input must be an existing readable regular file, not a symlink."
parent=$(CDPATH= cd -P "$(dirname "$input")" && pwd -P) || fail "Could not resolve the input directory."
name=${input##*/}
input=$parent/$name
[ -d "$parent" ] && [ -w "$parent" ] || fail "Input directory is not writable."
uid=$(id -u)
gid=$(id -g)
[ "$uid" -ne 0 ] || fail "Run as a non-root user without sudo."
command -v docker >/dev/null 2>&1 || fail "Docker and the Compose plugin are required."
[ -z "${DOCKER_HOST:-}" ] || fail "Unset DOCKER_HOST and select a local Unix-socket Docker context."
context=$(docker context show) || fail "Could not identify the Docker context."
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}') ||
    fail "Could not inspect the Docker context."
case $endpoint in
    unix:///*) socket=${endpoint#unix://} ;;
    *) fail "The Docker context must use a local Unix socket." ;;
esac
[ -S "$socket" ] || fail "The local Docker socket is unavailable."
security_options=$(docker --context "$context" info --format '{{json .SecurityOptions}}') ||
    fail "Could not inspect local Docker security options."
case $security_options in
    *name=rootless*|*name=userns*)
        fail "Use a local Docker Engine with standard UID/GID mapping; rootless Docker and userns-remap are not supported."
        ;;
esac
docker --context "$context" compose version >/dev/null ||
    fail "The Docker Compose plugin is required."
docker --context "$context" image inspect excel2dmn:local >/dev/null 2>&1 ||
    fail "Local image unavailable. From this checkout run: docker build -t excel2dmn:local ."

repo=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd -P) || fail "Could not locate the checkout."
[ -f "$repo/compose.yaml" ] || fail "Could not locate compose.yaml."
umask 077
output=$(mktemp -d "$parent/${name%.*}.dmn.XXXXXX") || fail "Could not create a fresh output directory."

export COMPOSE_DISABLE_ENV_FILE=1
unset COMPOSE_ENV_FILES
export EXCEL2DMN_INPUT="$input" EXCEL2DMN_OUTPUT="$output"
export EXCEL2DMN_UID="$uid" EXCEL2DMN_GID="$gid" EXCEL2DMN_PLATFORM="$platform"

printf 'Output directory: %s\n' "$output"
if docker --context "$context" compose --env-file /dev/null --project-directory "$repo" \
    --project-name excel2dmn-local -f "$repo/compose.yaml" run --rm --no-deps --pull never -T convert </dev/null; then
    exit 0
else
    status=$?
    printf 'Conversion failed; the fresh output directory may contain partial results.\n' >&2
    exit "$status"
fi
