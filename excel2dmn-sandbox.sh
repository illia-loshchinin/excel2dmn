#!/bin/sh
set -eu

fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
usage() { printf 'Usage: %s <input.xlsx> [--out-dir <folder>] [--platform camunda7|camunda8]\n' "$0"; }

case "${1:-}" in -h|--help) usage; exit 0 ;; '') usage >&2; exit 2 ;; esac
input=$1
shift
dest=
platform=
while [ "$#" -gt 0 ]; do
    [ "$#" -ge 2 ] || { usage >&2; exit 2; }
    case "$1" in
        --out-dir) [ -n "$2" ] && [ -z "$dest" ] || fail "Pass one non-empty output directory."; dest=$2 ;;
        --platform)
            [ -z "$platform" ] || fail "Pass one platform."
            case "$2" in camunda7|camunda8) platform=$2 ;; *) fail "Platform must be camunda7 or camunda8." ;; esac
            ;;
        *) usage >&2; exit 2 ;;
    esac
    shift 2
done

windows=false
case "$(uname -s)" in
    MINGW*|MSYS*)
        windows=true
        # Compose is a native Windows process. Pass drive paths, not MSYS paths.
        export MSYS2_ARG_CONV_EXCL='*'
        export MSYS2_ENV_CONV_EXCL='EXCEL2DMN_INPUT_FILE;EXCEL2DMN_OUTPUT_DIR'
        export COMPOSE_CONVERT_WINDOWS_PATHS=0
        input=$(cygpath -au "$input")
        if [ -n "$dest" ]; then dest=$(cygpath -au "$dest"); fi
        ;;
esac
root=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd -P)
case "$input" in /*) ;; *) input=$PWD/$input ;; esac
case "$input" in *.[xX][lL][sS][xX]) ;; *) fail "Input must be an .xlsx file." ;; esac
[ -f "$input" ] && [ -r "$input" ] && [ ! -L "$input" ] || fail "Input must be a readable regular file, not a symlink."
parent=$(CDPATH= cd -P -- "$(dirname -- "$input")" && pwd -P)
input=${parent%/}/${input##*/}
if [ -z "$dest" ]; then
    dest=${input%.*}.dmn
else
    case "$dest" in /*) ;; *) dest=$PWD/$dest ;; esac
fi
[ ! -L "$dest" ] || fail "Output must not be a symlink."
if [ -d "$dest" ]; then
    dest=$(CDPATH= cd -P -- "$dest" && pwd -P)
else
    base=${dest##*/}
    [ -n "$base" ] || fail "Output directory is invalid."
    parent=$(CDPATH= cd -P -- "$(dirname -- "$dest")" && pwd -P) || fail "The output folder's parent must exist."
    dest=${parent%/}/$base
fi
mount_input=$input
mount_dest=$dest
check_input=$input
check_dest=$dest
check_root=$root
if "$windows"; then
    mount_input=$(cygpath -am "$input")
    mount_dest=$(cygpath -am "$dest")
    mount_root=$(cygpath -am "$root")
    for path in "$mount_input" "$mount_dest" "$mount_root"; do
        case "$path" in [a-zA-Z]:/*) ;; *) fail "Use Windows drive paths, not UNC shares." ;; esac
        case "${path#??}" in *:*) fail "Use ordinary file paths, not alternate data streams." ;; esac
    done
    case "$mount_dest" in [a-zA-Z]:/) fail "Use a dedicated output folder, not a drive root." ;; esac
    check_input=$(printf '%s' "$mount_input" | tr '[:upper:]' '[:lower:]')
    check_dest=$(printf '%s' "$mount_dest" | tr '[:upper:]' '[:lower:]')
    check_root=$(printf '%s' "$mount_root" | tr '[:upper:]' '[:lower:]')
fi
case "$check_dest" in /) fail "Use a dedicated output folder." ;; esac
case "$check_input" in "$check_dest"/*) fail "The output folder must not include the workbook." ;; esac
case "$check_root" in "$check_dest"|"$check_dest"/*) fail "The output folder must not include the Sandbox kit." ;; esac
[ -z "${DOCKER_HOST:-}" ] || fail "Unset DOCKER_HOST and select a local Docker context."
cr=$(printf '\r')
context=$(docker context show) || fail "Cannot read Docker context."
context=${context%"$cr"}
case "$context" in ''|-*|*[!a-zA-Z0-9._-]*) fail "Invalid Docker context name." ;; esac
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}') || fail "Cannot inspect Docker context."
endpoint=${endpoint%"$cr"}
if "$windows"; then
    case "$endpoint" in
        npipe:////./pipe/dockerDesktopLinuxEngine|npipe:////./pipe/docker_engine) ;;
        *) fail "Select a local Docker Desktop Linux context." ;;
    esac
else
    case "$endpoint" in unix:///*) socket=${endpoint#unix://} ;; *) fail "Use a local Docker Unix socket." ;; esac
    [ -S "$socket" ] || fail "The local Docker socket is unavailable."
    uid=$(id -u)
    [ "$uid" -ne 0 ] || fail "Run without sudo."
    export EXCEL2DMN_UID="$uid" EXCEL2DMN_GID="$(id -g)"
fi
engine=$(docker --context "$context" info --format '{{.OSType}} {{json .SecurityOptions}}')
case "$engine" in linux\ *) ;; *) fail "Use a Linux container engine." ;; esac
case "$engine" in *name=rootless*|*name=userns*) fail "This launcher needs standard UID/GID mapping." ;; esac
if [ ! -d "$dest" ]; then (umask 077; mkdir -- "$dest"); fi
[ -d "$dest" ] && [ -w "$dest" ] || fail "Output directory is not writable."
printf 'Output base: %s\n' "$mount_dest"
export EXCEL2DMN_INPUT_FILE="$mount_input" EXCEL2DMN_OUTPUT_DIR="$mount_dest"
set --
if [ -n "$platform" ]; then set -- --platform "$platform"; fi
cd -- "$root"
exec docker --context "$context" compose -f compose.yaml run --rm convert-file "$@"
