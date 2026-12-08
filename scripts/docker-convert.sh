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
# Docker --mount values use CSV field syntax; never allow separators or quotes.
newline='
'
carriage_return=$(printf '\r')
check_mount_path() {
    case $1 in
        *,*|*'"'*|*"$newline"*|*"$carriage_return"*)
            fail "Input path must not contain commas, double quotes, or line breaks."
            ;;
    esac
}
check_mount_path "$input"
case $input in
    *.[xX][lL][sS][xX]) ;;
    *) fail "Input must be an .xlsx file." ;;
esac
[ -f "$input" ] && [ -r "$input" ] && [ ! -L "$input" ] ||
    fail "Input must be an existing readable regular file, not a symlink."
# Keep trailing newlines in symlink-resolved directory names until validation.
parent=$(CDPATH= cd -P "$(dirname "$input")" && pwd -P && printf '.') ||
    fail "Could not resolve the input directory."
parent=${parent%.}
parent=${parent%"$newline"}
name=${input##*/}
input=${parent%/}/$name
check_mount_path "$input"
[ -d "$parent" ] && [ -w "$parent" ] || fail "Input directory is not writable."
uid=$(id -u)
gid=$(id -g)
[ "$uid" -ne 0 ] || fail "Run as a non-root user without sudo."
command -v docker >/dev/null 2>&1 || fail "Docker Engine and its CLI are required."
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
image=${EXCEL2DMN_SANDBOX_IMAGE:-excel2dmn:local}
if [ -n "${EXCEL2DMN_SANDBOX_IMAGE:-}" ]; then
    case $image in *"$newline"*|*"$carriage_return"*) fail "Invalid image reference." ;; esac
    printf '%s\n' "$image" | grep -Eq '^([a-z0-9][a-z0-9._:/-]*@)?sha256:[0-9a-f]{64}$' ||
        fail "Use an immutable Docker image ID or repository digest."
fi
image_id=$(docker --context "$context" image inspect --format '{{.Id}}' -- "$image") ||
    fail "Image not available locally. Install the approved image first."
case $image_id in *"$newline"*|*"$carriage_return"*) fail "Invalid Docker image ID." ;; esac
printf '%s\n' "$image_id" | grep -Eq '^sha256:[0-9a-f]{64}$' ||
    fail "Docker did not return an immutable image ID."

umask 077
output=$(mktemp -d "${parent%/}/${name%.*}.dmn.XXXXXX") || fail "Could not create a fresh output directory."

printf 'Output directory: %s\n' "$output"
if docker --context "$context" run --rm --pull=never --init \
    --user "$uid:$gid" --network none --read-only --cap-drop ALL \
    --security-opt=no-new-privileges=true --memory 768m --pids-limit 64 --cpus 1.0 \
    --env NODE_OPTIONS=--max-old-space-size=512 \
    --mount "type=bind,src=$input,dst=/input/workbook.xlsx,readonly" \
    --mount "type=bind,src=$output,dst=/output" \
    "$image_id" convert /input/workbook.xlsx --out-dir /output --platform "$platform" </dev/null; then
    exit 0
else
    status=$?
    printf 'Conversion failed; the fresh output directory may contain partial results.\n' >&2
    exit "$status"
fi
