#!/bin/bash
set -euo pipefail

case "$(uname -s)" in MINGW*|MSYS*) ;; *) echo 'Run this test in Git Bash.' >&2; exit 1 ;; esac
repo=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/stub" "$tmp/work files"
export SANDBOX_TEST_LOG="$tmp/args"
export PATH="$tmp/stub:$PATH"
unset DOCKER_HOST EXCEL2DMN_UID EXCEL2DMN_GID
cat > "$tmp/stub/docker" <<'STUB'
#!/bin/sh
set -eu
if [ "$1 $2" = "context show" ]; then
    printf 'desktop-linux\r\n'
elif [ "$1 $2" = "context inspect" ]; then
    printf '%s\r\n' "${SANDBOX_TEST_ENDPOINT:-npipe:////./pipe/dockerDesktopLinuxEngine}"
elif [ "$1 $2 $3" = "--context desktop-linux info" ]; then
    printf 'linux ["name=seccomp"]\r\n'
elif [ "$1 $2 $3" = "--context desktop-linux compose" ]; then
    [ "${EXCEL2DMN_UID:-}" = "" ] && [ "${EXCEL2DMN_GID:-}" = "" ]
    [ "$MSYS2_ARG_CONV_EXCL" = "*" ]
    [ "$MSYS2_ENV_CONV_EXCL" = "EXCEL2DMN_INPUT_FILE;EXCEL2DMN_OUTPUT_DIR" ]
    printf '%s\n' "$@" "$EXCEL2DMN_INPUT_FILE" "$EXCEL2DMN_OUTPUT_DIR" > "$SANDBOX_TEST_LOG"
else
    exit 12
fi
STUB
chmod +x "$tmp/stub/docker"
cd "$tmp/work files"
printf 'synthetic input for argument test\n' > 'Shipping Rules.xlsx'
input=$(cygpath -am 'Shipping Rules.xlsx')
default=$(cygpath -am 'Shipping Rules.dmn')
actual=$tmp/expected
bash "$repo/excel2dmn-sandbox.sh" "$input"
printf '%s\n' --context desktop-linux compose -f compose.yaml run --rm convert-file "$input" "$default" > "$actual"
diff -u "$actual" "$SANDBOX_TEST_LOG"
[ -d 'Shipping Rules.dmn' ]

custom=$(cygpath -am 'DMN exports')
bash "$repo/excel2dmn-sandbox.sh" 'Shipping Rules.xlsx' --out-dir "$custom" --platform camunda8
printf '%s\n' --context desktop-linux compose -f compose.yaml run --rm convert-file --platform camunda8 "$input" "$custom" > "$actual"
diff -u "$actual" "$SANDBOX_TEST_LOG"
[ -d 'DMN exports' ]

rm -- "$SANDBOX_TEST_LOG"
if bash "$repo/excel2dmn-sandbox.sh" "$input" --out-dir "$(cygpath -am .)"; then
    echo 'Unexpected success with output folder containing the source.' >&2; exit 1
fi
if SANDBOX_TEST_ENDPOINT=tcp://docker.example:2376 bash "$repo/excel2dmn-sandbox.sh" "$input"; then
    echo 'Unexpected success with a remote Docker context.' >&2; exit 1
fi
[ ! -e "$SANDBOX_TEST_LOG" ]
printf 'Git Bash argument contract passed (Docker stub).\n'
