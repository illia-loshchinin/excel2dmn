#!/bin/sh
set -eu

fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
usage() {
    printf '%s\n' 'Usage: docker compose run --rm convert <workbook.xlsx> [--out-dir <folder>] [--platform camunda7|camunda8]' \
        '       docker compose run --rm convert --input-dir <folder> [--out-dir <folder>] [--platform camunda7|camunda8]'
}
safe_component() {
    case "$1" in ''|.|..|*/*|*\\*|*:*|*"$newline"*|*"$cr"*) return 1 ;; esac
}
is_workbook() {
    case "$1" in '~$'*) return 1 ;; ?*.[xX][lL][sS][xX]) return 0 ;; *) return 1 ;; esac
}

resolve_directory() {
    path=$1
    rest=$2
    while :; do
        component=${rest%%/*}
        safe_component "$component" || fail "Directory must be relative to the kit's input or output folder."
        path=$path/$component
        [ ! -L "$path" ] || fail "Directory components must not be symlinks."
        if [ -e "$path" ] && [ ! -d "$path" ]; then fail "Path component is not a directory."; fi
        case "$rest" in */*) rest=${rest#*/} ;; *) break ;; esac
    done
    printf '%s\n' "$path"
}

convert_one() (
    input=$1
    output=$2
    [ -f "$input" ] && [ ! -L "$input" ] || fail "Provide a regular Excel file, not a symlink."
    mkdir -p -- "$output" || exit 1
    stage=$(mktemp -d "$output/.pending.XXXXXXXX") || fail "Could not write to the dedicated output directory."
    trap 'if [ -d "$stage" ]; then rm -rf -- "$stage"; fi' EXIT
    result=$output/run.${stage##*.}
    set --
    if [ -n "$platform" ]; then set -- --platform "$platform"; fi
    node /app/bin/excel2dmn.js convert "$input" --out-dir "$stage" --config /input/config.json "$@" || exit $?
    mv -T -n -- "$stage" "$result" || exit $?
    [ ! -d "$stage" ] || fail "Could not publish output; the destination already exists."
    case "$mode" in
        workspace) printf 'Output directory: output/%s\n' "${result#/output/}" ;;
        file) printf 'Result folder: %s\n' "${result##*/}" ;;
    esac
)

newline='
'
cr=$(printf '\r')
mode=${1:-}
shift
relative=
batch=
case "$mode" in
    workspace)
        case "${1:-}" in
            -h|--help) usage; exit 0 ;;
            '') usage >&2; exit 2 ;;
            --input-dir)
                [ "$#" -ge 2 ] && [ -n "$2" ] || fail "Pass an input folder, or . for the entire input folder."
                batch=$2
                shift 2
                ;;
            *)
                name=$1
                shift
                safe_component "$name" && is_workbook "$name" || fail "Pass an .xlsx filename from the kit's input folder."
                input=/input/inbox/$name
                ;;
        esac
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
[ -f /input/config.json ] || fail "Keep sandbox.config.json beside compose.yaml ({} for defaults)."
umask 077
if [ "$mode" = file ]; then
    convert_one "$input" /output
elif [ -z "$batch" ]; then
    output=$(resolve_directory /output "${relative:-${name%.*}.dmn}") || exit 1
    convert_one "$input" "$output"
else
    inbox=/input/inbox
    if [ "$batch" != . ]; then inbox=$(resolve_directory "$inbox" "$batch") || exit 1; fi
    [ -d "$inbox" ] || fail "Input folder does not exist in the kit."
    destination=/output
    if [ -n "$relative" ]; then destination=$(resolve_directory "$destination" "$relative") || exit 1; fi
    good=0 bad=0
    for workbook in "$inbox"/*; do
        name=${workbook##*/}
        is_workbook "$name" || continue
        [ ! -d "$workbook" ] || continue
        if safe_component "$name" &&
            output=$(resolve_directory "$destination" "${name%.*}.dmn") &&
            convert_one "$workbook" "$output"; then
            good=$((good + 1))
        else
            bad=$((bad + 1))
            printf 'Failed: %s\n' "$name" >&2
        fi
    done
    [ "$((good + bad))" -gt 0 ] || fail "No .xlsx workbooks found in the selected folder."
    printf 'Batch: %s succeeded, %s failed.\n' "$good" "$bad"
    [ "$bad" -eq 0 ]
fi
