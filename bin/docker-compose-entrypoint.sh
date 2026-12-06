#!/bin/sh
# One-shot conversion. The CLI's ordinary Docker entrypoint is unchanged.
set -eu

fail() { printf 'error: %s\n' "$*" >&2; exit 1; }

case "$#" in
    0) ;;
    2)
        [ "$1" = "--platform" ] || fail "Usage: convert [--platform camunda7|camunda8]"
        case "$2" in camunda7|camunda8) ;; *) fail "Platform must be camunda7 or camunda8." ;; esac
        ;;
    *) fail "Usage: convert [--platform camunda7|camunda8]" ;;
esac
[ "$(id -u)" -ne 0 ] || fail "Use a non-root container user."
[ -f /input/workbook.xlsx ] || fail "Place an Excel workbook named input.xlsx beside compose.yaml."
[ -f /input/config.json ] || fail "Keep sandbox.config.json beside compose.yaml ({} for defaults)."

umask 077
stage=$(mktemp -d /output/.pending.XXXXXXXX) || fail "Could not write to the dedicated output directory."
trap 'if [ -d "$stage" ]; then rm -rf -- "$stage"; fi' EXIT
result=/output/run.${stage##*.}

node /app/bin/excel2dmn.js convert /input/workbook.xlsx --out-dir "$stage" --config /input/config.json "$@"
# GNU mv is part of the Debian image; never replace any existing result.
mv -T -n -- "$stage" "$result"
[ ! -d "$stage" ] || fail "Could not publish output; the destination already exists."
printf 'Output directory: output/%s\n' "${result##*/}"
