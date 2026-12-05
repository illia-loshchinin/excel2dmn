#!/usr/bin/env bash
# Run only against the repository's synthetic workbook, never a user's files.
set -euo pipefail

fail() { printf 'Docker smoke test failed: %s\n' "$*" >&2; exit 1; }

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd -- "$root"
command -v docker >/dev/null || fail "Docker is required"
command -v python3 >/dev/null || fail "Python 3 is required"
[[ $(id -u) != 0 ]] || fail "run as a non-root host user; the wrapper must map your UID"
[[ -z ${DOCKER_HOST:-} ]] || fail "unset DOCKER_HOST and select a local Unix-socket context"
context=$(docker context show) || fail "could not identify the Docker context"
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}') ||
  fail "could not inspect the Docker context"
[[ $endpoint == unix:///* && -S ${endpoint#unix://} ]] || fail "a local Docker Unix socket is required"
d=(docker --context "$context")
"${d[@]}" info >/dev/null 2>&1 || fail "start Docker before running this test"
"${d[@]}" compose version >/dev/null || fail "Docker Compose is required"
export COMPOSE_DISABLE_ENV_FILE=1
unset COMPOSE_ENV_FILES
compose=("${d[@]}" compose --env-file /dev/null --project-directory "$root" --project-name excel2dmn-smoke -f "$root/compose.yaml")

work=$(mktemp -d)
work=$(cd -- "$work" && pwd -P)
trap 'rm -rf -- "$work"' EXIT
[[ $work != "$root" && $work != "$root/"* ]] || fail "temporary directory must be outside the build context"
mkdir -- "$work/host path with spaces" "$work/runtime probe"
export TMPDIR="$work"
fixture="$root/test/fixtures/shipping_rates_DMN.xlsx"
workbook="$work/host path with spaces/shipping rates.xlsx"
cp -- "$fixture" "$workbook"

sha256() {
  python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"
}
original_hash=$(sha256 "$workbook")

"${d[@]}" build -t excel2dmn:local .

run_conversion() {
  local log=$1
  shift
  if ! ./scripts/docker-convert.sh "$workbook" "$@" >"$log" 2>&1; then
    cat -- "$log" >&2
    fail "wrapper conversion failed"
  fi
  local output
  output=$(sed -n 's/^Output directory: //p' "$log")
  [[ $output == "$work/"* && $output != *$'\n'* && -d $output ]] ||
    fail "wrapper did not report one existing output directory under the temporary sandbox"
  printf '%s\n' "$output"
}

c7=$(run_conversion "$work/camunda7.log")
c8=$(run_conversion "$work/camunda8.log" camunda8)
[[ $c7 != "$c8" ]] || fail "runs reused an output directory"
[[ $(sha256 "$workbook") == "$original_hash" ]] || fail "input workbook changed"

python3 - "$c7" "$c8" "$root/test/fixtures" <<'PY'
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

ns = {"d": "https://www.omg.org/spec/DMN/20191111/MODEL/"}
for target, expected in zip(sys.argv[1:3], ("shipping_rates.expected.dmn", "shipping_rates.c8.expected.dmn")):
    files = sorted(Path(target).glob("*.dmn"))
    assert [file.name for file in files] == ["SHIPPING_RATES.dmn"], files
    actual = ET.parse(files[0])
    table = actual.find("d:decision[@id='SHIPPING_RATES']/d:decisionTable", ns)
    assert table is not None, "missing expected decision table"
    assert len(table.findall("d:input", ns)) == 5
    assert len(table.findall("d:output", ns)) == 2
    assert len(table.findall("d:rule", ns)) > 1
    golden = Path(sys.argv[3]) / expected
    assert ET.canonicalize(from_file=files[0]) == ET.canonicalize(from_file=golden), expected
PY

# Use the actual Compose service for network, identity and mount checks. It only
# reads local process and mount metadata and writes a temporary probe.
export EXCEL2DMN_INPUT="$workbook" EXCEL2DMN_OUTPUT="$work/runtime probe"
export EXCEL2DMN_UID="$(id -u)" EXCEL2DMN_GID="$(id -g)" EXCEL2DMN_PLATFORM=camunda7

"${compose[@]}" config --format json >"$work/compose.json"
python3 - "$work/compose.json" "$EXCEL2DMN_UID" "$EXCEL2DMN_GID" <<'PY'
import json
import sys

service = json.load(open(sys.argv[1]))["services"]["convert"]
assert service["image"] == "excel2dmn:local"
assert "build" not in service
assert service["user"] == f"{sys.argv[2]}:{sys.argv[3]}"
assert service["network_mode"] == "none"
assert service["read_only"] is True
assert {cap.lower() for cap in service["cap_drop"]} == {"all"}
assert any(opt in ("no-new-privileges", "no-new-privileges:true", "no-new-privileges=true")
           for opt in service["security_opt"])
volumes = {volume["target"]: volume for volume in service["volumes"]}
assert set(volumes) == {"/input/workbook.xlsx", "/output"}
assert all(volume["type"] == "bind" for volume in volumes.values())
assert volumes["/input/workbook.xlsx"]["read_only"] is True
assert not volumes["/output"].get("read_only", False)
PY

"${compose[@]}" run --rm --no-deps --pull never -T --entrypoint node convert -e '
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const os = require("node:os");
  assert.notEqual(process.getuid(), 0, "root user");
  const status = fs.readFileSync("/proc/self/status", "utf8");
  assert.match(status, /^CapEff:\s+0+$/m);
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  assert.ok(Object.keys(os.networkInterfaces()).every((name) => name === "lo"),
            "unexpected external network interface");
  const rows = fs.readFileSync("/proc/self/mountinfo", "utf8").trim().split("\n");
  for (const path of ["/", "/input/workbook.xlsx"]) {
    const mount = rows.map((line) => line.split(" ")).find((fields) => fields[4] === path);
    assert.ok(mount?.[5].split(",").includes("ro"), path + " is not read-only");
  }
  fs.writeFileSync("/output/write-probe", String(process.getuid()) + ":" + String(process.getgid()));
'
[[ $(cat -- "$EXCEL2DMN_OUTPUT/write-probe") == "$EXCEL2DMN_UID:$EXCEL2DMN_GID" ]] ||
  fail "container output ownership mapping differs from the host user"

wrong_ext="$work/host path with spaces/not a workbook.txt"
cp -- "$workbook" "$wrong_ext"
broken="$work/host path with spaces/invalid workbook.xlsx"
printf 'not a ZIP workbook\n' >"$broken"
for bad_input in "$work/missing.xlsx" "$wrong_ext" "$broken"; do
  if ./scripts/docker-convert.sh "$bad_input" >"$work/rejected.log" 2>&1; then
    fail "wrapper accepted invalid input: $(basename -- "$bad_input")"
  fi
done
if ./scripts/docker-convert.sh "$workbook" unsupported-platform >"$work/rejected.log" 2>&1; then
  fail "wrapper accepted unsupported platform"
fi
[[ $(sha256 "$workbook") == "$original_hash" ]] || fail "input workbook changed"
printf 'Docker smoke passed: both platforms, isolated runtime, immutable input, fresh outputs, invalid input rejection.\n'
