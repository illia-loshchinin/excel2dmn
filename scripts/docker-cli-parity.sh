#!/usr/bin/env bash
# Compare the Docker CLI against the exact CLI in the verified release archive. No publication.
set -euo pipefail

[ "$#" -eq 1 ] || { echo "Usage: $0 <initialized-offline-kit>" >&2; exit 2; }
source_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
bundle=$(cd -- "$1" && pwd -P)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
kit=$work/kit
host=$work/npm
mkdir -p "$kit/input" "$kit/output" "$host"
cp "$bundle/compose.yaml" "$bundle/.env" "$kit/"
printf '%s\n' '{"platform":"camunda7","output":{"fileNameTemplate":"configured-<decisionId>.dmn"}}' > "$kit/sandbox.config.json"
fixtures=$source_root/test/fixtures
cp "$fixtures/shipping_rates_DMN.xlsx" "$kit/input/Shipping Rates.xlsx"
cp "$fixtures/genuine_overlap.xlsx" "$kit/input/overlap.xlsx"
cp "$fixtures/broken_type.xlsx" "$kit/input/broken.xlsx"

# Install the release archive as a consumer. A bundled node_modules only contains
# the ExcelJS tree, and the CLI still needs its other production dependencies.
(
    cd "$source_root"
    npm run pack:release
    version=$(node -p 'require("./package.json").version')
    printf '%s\n' '{"name":"parity-check","private":true}' > "$host/package.json"
    npm install --prefix "$host" --ignore-scripts --no-audit --no-fund "$source_root/excel2dmn-$version.tgz"
)
npm_cli=$host/node_modules/excel2dmn/bin/excel2dmn.js
container=(docker compose --project-directory "$kit" -f "$kit/compose.yaml" run --rm -T cli)

convert_args() {
    host_args=()
    for arg; do
        case "$arg" in
            /input/*) host_args+=("$kit/input/${arg#/input/}") ;;
            /output/*) host_args+=("$host/${arg#/output/}") ;;
            /output) host_args+=("$host") ;;
            /sandbox.config.json) host_args+=("$kit/sandbox.config.json") ;;
            *) host_args+=("$arg") ;;
        esac
    done
}
run_host() (
    convert_args "$@"
    cd "$host"
    node "$npm_cli" "${host_args[@]}"
)
both() {
    run_host "$@"
    "${container[@]}" "$@"
}
must_fail_in_both() {
    local native_rc=0 docker_rc=0
    run_host "$@" > "$work/npm.error" 2>&1 || native_rc=$?
    "${container[@]}" "$@" > "$work/docker.error" 2>&1 || docker_rc=$?
    if [ "$native_rc" -ne 1 ] || [ "$docker_rc" -ne "$native_rc" ]; then
        cat "$work/npm.error" "$work/docker.error" >&2
        echo "Expected the same CLI failure (npm=$native_rc, Docker=$docker_rc)" >&2
        return 1
    fi
}

# Help comparisons cover the complete option and command surface, including aliases.
for cmd in root convert import init config; do
    args=()
    if [ "$cmd" != root ]; then args+=("$cmd"); fi
    run_host "${args[@]}" --help > "$work/host.help"
    "${container[@]}" "${args[@]}" --help > "$work/docker.help"
    diff -u "$work/host.help" "$work/docker.help"
done
test "$(run_host --version)" = "$("${container[@]}" --version)"

# Native CLI actions, stdout, artifact contents, and exit-code behavior.
both convert '/input/Shipping Rates.xlsx' --out-dir /output/validation --validate-only --sheet 'Shipping Rates_ DMN'
test ! -e "$host/validation"
test ! -e "$kit/output/validation"
both '/input/Shipping Rates.xlsx' --out /output/explicit.dmn
cmp "$host/explicit.dmn" "$kit/output/explicit.dmn"
both convert '/input/Shipping Rates.xlsx' --out-dir /output/dmn --config /sandbox.config.json \
    --platform camunda8 --namespace 'urn:excel2dmn:parity' --hit-policy FIRST --json --no-pretty
diff -r "$host/dmn" "$kit/output/dmn"
grep -Fq 'executionPlatform="Camunda Cloud"' "$kit/output/dmn/configured-SHIPPING_RATES.dmn"
grep -Fq 'namespace="urn:excel2dmn:parity"' "$kit/output/dmn/configured-SHIPPING_RATES.dmn"
test -s "$kit/output/dmn/configured-SHIPPING_RATES.model.json"
run_host convert /input/overlap.xlsx --analyze --validate-only > "$work/native.analysis"
"${container[@]}" convert /input/overlap.xlsx --analyze --validate-only > "$work/docker.analysis"
diff -u "$work/native.analysis" "$work/docker.analysis"
grep -Eiq 'overlap' "$work/docker.analysis"
must_fail_in_both convert /input/broken.xlsx --out-dir /output/invalid

both import /output/explicit.dmn --out /output/imported.xlsx --config /sandbox.config.json
both init --out /output/template.xlsx --name 'Parity Decision' --sheet 'Parity DMN' --config /sandbox.config.json --minimal
must_fail_in_both init --out /output/template.xlsx
both init --out /output/template.xlsx --name 'Parity Decision forced' --sheet 'Parity DMN' --force
# ZIP container timestamps can differ; compare actual Office workbook payloads.
python3 - "$host" "$kit/output" <<'PY'
import os
import sys
import zipfile

def payload(path):
    with zipfile.ZipFile(path) as book:
        return {name: book.read(name) for name in book.namelist() if name.startswith("xl/")}

for filename in ("imported.xlsx", "template.xlsx"):
    expected = payload(os.path.join(sys.argv[1], filename))
    assert "xl/workbook.xml" in expected
    assert expected == payload(os.path.join(sys.argv[2], filename)), filename
PY
both config --out /output/defaults.json --defaults --full
cmp "$host/defaults.json" "$kit/output/defaults.json"
must_fail_in_both config --out /output/defaults.json --defaults
both config --out /output/defaults.json --defaults --force
cmp "$host/defaults.json" "$kit/output/defaults.json"

# Drive a real PTY so the interactive wizard, not the non-tty fallback, runs.
(
    cd "$source_root"
    node --input-type=module - <<'JS'
import { PROMPTS } from './src/init-config.js';
const answers = PROMPTS.filter((p) => !p.advanced).map((p) => p.path === 'platform' ? 'camunda8' : '');
process.stdout.write([...answers, '', ...Array(10).fill('')].join('\n') + '\n');
JS
) > "$work/answers"
(cd "$host" && timeout 40s script -qec "node '$npm_cli' config --out wizard.json" /dev/null < "$work/answers") > "$work/npm.wizard"
(cd "$kit" && timeout 40s script -qec 'docker compose run --rm cli config --out wizard.json' /dev/null < "$work/answers") > "$work/docker.wizard"
cmp "$host/wizard.json" "$kit/output/wizard.json"
grep -Fq '"platform": "camunda8"' "$kit/output/wizard.json"
echo 'Docker CLI matches the packed npm CLI for help/version, conversion flags, import, templates, config wizard, and errors.'
