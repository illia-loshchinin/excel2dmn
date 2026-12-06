#!/bin/sh
# One-shot conversion. The CLI's ordinary Docker entrypoint is unchanged.
set -eu

fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
usage() { printf '%s\n' 'Usage: docker compose run --rm convert <workbook.xlsx> [--out-dir <relative-folder>] [--platform camunda7|camunda8]'; }
safe_component() {
    case "$1" in ''|.|..|*/*|*\\*|*:*|*"$newline"*|*"$cr"*) return 1 ;; esac
}

newline='
'
cr=$(printf '\r')
mode=${1:-}
shift
relative=
output=/output
case "$mode" in
    workspace)
        case "${1:-}" in -h|--help) usage; exit 0 ;; '') usage >&2; exit 2 ;; esac
        name=$1
        shift
        safe_component "$name" || fail "Pass a workbook filename from the kit's input folder."
        case "$name" in ?*.[xX][lL][sS][xX]) ;; *) fail "Input must be an .xlsx file." ;; esac
        input=/input/inbox/$name
        ;;
    file) input=/input/workbook.xlsx ;;
    *) fail "Invalid Sandbox mode." ;;
esac
platform=
while [ "$#" -gt 0 ]; do
    [ "$#" -ge 2 ] || { usage >&2; exit 2; }
    case "$1" in
        --platform)
            [ -z "$platform" ] || fail "Pass one platform."
            case "$2" in camunda7|camunda8) platform=$2 ;; *) fail "Platform must be camunda7 or camunda8." ;; esac
            ;;
        --out-dir)
            [ "$mode" = workspace ] && [ -z "$relative" ] && [ -n "$2" ] || fail "Pass one non-empty relative output directory."
            relative=$2
            ;;
        *) usage >&2; exit 2 ;;
    esac
    shift 2
done

[ "$(id -u)" -ne 0 ] || fail "Use a non-root container user."
[ -f "$input" ] && [ ! -L "$input" ] || fail "Provide a regular Excel file, not a symlink."
[ -f /input/config.json ] || fail "Keep sandbox.config.json beside compose.yaml ({} for defaults)."

umask 077
if [ "$mode" = workspace ]; then
    relative=${relative:-${name%.*}.dmn}
    # Validate all components before writing anything. Reject existing symlinks.
    rest=$relative
    while :; do
        component=${rest%%/*}
        safe_component "$component" || fail "Output must stay inside the kit's output folder."
        output=$output/$component
        [ ! -L "$output" ] || fail "Output folders must not be symlinks."
        if [ -e "$output" ] && [ ! -d "$output" ]; then fail "Output path is not a directory."; fi
        case "$rest" in */*) rest=${rest#*/} ;; *) break ;; esac
    done
    mkdir -p -- "$output"
fi
stage=$(mktemp -d "$output/.pending.XXXXXXXX") || fail "Could not write to the dedicated output directory."
trap 'if [ -d "$stage" ]; then rm -rf -- "$stage"; fi' EXIT
result=$output/run.${stage##*.}

set --
if [ -n "$platform" ]; then set -- --platform "$platform"; fi
node /app/bin/excel2dmn.js convert "$input" --out-dir "$stage" --config /input/config.json "$@"
# GNU mv is part of the Debian image; never replace any existing result.
mv -T -n -- "$stage" "$result"
[ ! -d "$stage" ] || fail "Could not publish output; the destination already exists."
if [ "$mode" = workspace ]; then
    printf 'Output directory: output/%s/%s\n' "$relative" "${result##*/}"
else
    printf 'Result folder: %s\n' "${result##*/}"
fi
