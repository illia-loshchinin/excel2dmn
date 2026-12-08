#!/bin/bash
set -euo pipefail

case "$(uname -s)" in MINGW*|MSYS*) ;; *) echo 'Run this test in Git Bash.' >&2; exit 1 ;; esac
repo=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
# Test the files produced by a fresh Windows-style checkout, not a tar archive.
checkout="$tmp/crlf checkout"
git clone --quiet -c core.autocrlf=true -- "$repo" "$checkout"
for script in excel2dmn-sandbox.sh bin/docker-compose-entrypoint.sh; do
    if LC_ALL=C grep -q "$(printf '\r')" "$checkout/$script"; then
        printf 'Unexpected CRLF in fresh checkout: %s\n' "$script" >&2
        exit 1
    fi
done
bash "$checkout/excel2dmn-sandbox.sh" init --help >/dev/null
sh "$checkout/bin/docker-compose-entrypoint.sh" workspace --help >/dev/null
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
elif [ "$1 $2 $3 $4" = "--context desktop-linux compose version" ]; then
    printf 'Docker Compose stub\r\n'
elif [ "$1 $2 $3" = "--context desktop-linux pull" ]; then
    printf '%s\n' "$4" > "$SANDBOX_TEST_LOG"
elif [ "$1 $2 $3 $4" = "--context desktop-linux image inspect" ]; then
    printf 'sha256:%064d linux\r\n' 1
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
kit="$tmp/install kit"
mkdir "$kit"
cp "$repo/excel2dmn-sandbox.sh" "$repo/compose.yaml" "$repo/sandbox.config.json" "$kit/"
printf 'USER_SETTING=kept\n' > "$kit/.env"
printf '{"platform":"camunda8"}\n' > custom.json
registry="registry.example/tools/excel2dmn@sha256:$(printf '%064d' 2)"
bash "$kit/excel2dmn-sandbox.sh" init --image "$registry" --config custom.json
grep -Fx "$registry" "$SANDBOX_TEST_LOG"
grep -Fx "EXCEL2DMN_SANDBOX_IMAGE=sha256:$(printf '%064d' 1)" "$kit/.env"
grep -Fx USER_SETTING=kept "$kit/.env"
cmp custom.json "$kit/sandbox.config.json"
test -d "$kit/input" && test -d "$kit/output"
printf 'Git Bash conversion and registry-init contracts passed (Docker stub).\n'
