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
real_docker=$(command -v docker)

work=$(mktemp -d)
work=$(cd -- "$work" && pwd -P)
trap 'rm -rf -- "$work"' EXIT
[[ $work != "$root" && $work != "$root/"* ]] || fail "temporary directory must be outside the build context"
mkdir -- "$work/host path with spaces" "$work/bin"
export TMPDIR="$work"
fixture="$root/test/fixtures/shipping_rates_DMN.xlsx"
workbook="$work/host path with spaces/shipping rates.xlsx"
cp -- "$fixture" "$workbook"

sha256() {
  python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"
}
original_hash=$(sha256 "$workbook")

"${d[@]}" build -t excel2dmn:local .
image_id=$("${d[@]}" image inspect --format '{{.Id}}' excel2dmn:local)

# Record the wrapper's NUL-delimited run arguments; forward all calls to the
# actual local engine. The fixture and both output directories are synthetic.
cat >"$work/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --context && ${3:-} == run ]] || [[ ${1:-} == run ]]; then
  printf '%s\0' "$@" >"$SMOKE_DOCKER_ARGV"
fi
exec "$SMOKE_REAL_DOCKER" "$@"
SH
chmod +x "$work/bin/docker"

run_conversion() {
  local log=$1
  shift
  if ! SMOKE_DOCKER_ARGV="$log.argv" SMOKE_REAL_DOCKER="$real_docker" PATH="$work/bin:$PATH" \
    ./scripts/docker-convert.sh "$workbook" "$@" >"$log" 2>&1; then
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

# Probe the container using exactly the run flags used by the wrapper, except
# replace the image entrypoint with a metadata-only Node program.
cat >"$work/probe.js" <<'JS'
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
JS
python3 - "$real_docker" "$context" "$work" "$workbook" "$c7" "$c8" "$(id -u):$(id -g)" "$image_id" <<'PY'
from pathlib import Path
import os
import subprocess
import sys

docker, context, tmp, workbook, c7, c8, user, image = sys.argv[1:]
work = Path(tmp)

def read_run(log, output, platform):
    raw = (work / f"{log}.argv").read_bytes()
    assert raw and raw.endswith(b"\0"), "missing Docker run argument log"
    args = [os.fsdecode(arg) for arg in raw.split(b"\0")[:-1]]
    assert args[:3] == ["--context", context, "run"], args[:3]
    image_index = args.index(image, 3)
    flags = args[3:image_index]
    command = args[image_index + 1:]
    assert command in (
        ["convert", "/input/workbook.xlsx", "--out-dir", "/output", "--platform", platform],
        ["/input/workbook.xlsx", "--out-dir", "/output", "--platform", platform],
    ), command

    def values(name):
        return [
            flags[i+1] if arg == name else arg[len(name)+1:]
            for i, arg in enumerate(flags)
            if arg == name or arg.startswith(name + "=")
        ]

    assert "--rm" in flags and "--read-only" in flags and "--init" in flags
    assert values("--pull") == ["never"]
    assert values("--network") == ["none"]
    assert [value.lower() for value in values("--cap-drop")] == ["all"]
    assert values("--user") == [user]
    assert len(values("--security-opt")) == 1
    assert values("--security-opt")[0] in {"no-new-privileges", "no-new-privileges:true", "no-new-privileges=true"}
    assert values("--memory") == ["768m"]
    assert values("--pids-limit") == ["64"]
    assert [float(value) for value in values("--cpus")] == [1.0]
    assert values("--env") == ["NODE_OPTIONS=--max-old-space-size=512"]
    assert not any(
        flag.split("=")[0] in {"--privileged", "--device", "--cap-add", "--entrypoint", "--volume", "-v", "--volumes-from", "--env-file", "-e"}
        or flag.startswith("-v") and not flag.startswith("--")
        for flag in flags
    ), "unexpected elevated access or extra mounts"
    mounts = {}
    for value in values("--mount"):
        parts = dict((part.split("=", 1) if "=" in part else (part, "true")) for part in value.split(","))
        assert parts.get("type") == "bind"
        target = next(parts[key] for key in ("target", "dst", "destination") if key in parts)
        source = next(parts[key] for key in ("source", "src") if key in parts)
        assert target not in mounts, "duplicate mount target"
        mounts[target] = (source, parts.get("readonly", parts.get("ro", "false")))
    assert mounts == {"/input/workbook.xlsx": (workbook, "true"), "/output": (output, "false")}, mounts
    return args[:image_index]

flags = read_run("camunda7.log", c7, "camunda7")
read_run("camunda8.log", c8, "camunda8")
subprocess.run(
    [docker, *flags, "--entrypoint", "node", image, "-e", (work / "probe.js").read_text()],
    stdin=subprocess.DEVNULL,
    check=True,
)
assert (Path(c7) / "write-probe").read_text() == user, "container UID/GID differs from the host"
PY

wrong_ext="$work/host path with spaces/not a workbook.txt"
cp -- "$workbook" "$wrong_ext"
broken="$work/host path with spaces/invalid workbook.xlsx"
printf 'not a ZIP workbook\n' >"$broken"
linked="$work/host path with spaces/symlink.xlsx"
comma="$work/host path with spaces/comma,name.xlsx"
quote="$work/host path with spaces/quote\"name.xlsx"
ln -s -- "$workbook" "$linked"
cp -- "$workbook" "$comma"
cp -- "$workbook" "$quote"
reject_early() {
  rm -f -- "$work/rejected.argv"
  if SMOKE_DOCKER_ARGV="$work/rejected.argv" SMOKE_REAL_DOCKER="$real_docker" PATH="$work/bin:$PATH" \
    ./scripts/docker-convert.sh "$@" >"$work/rejected.log" 2>&1; then
    fail "wrapper accepted invalid arguments"
  fi
  [[ ! -e $work/rejected.argv ]] || fail "invalid arguments reached Docker run"
}
for bad_input in "$work/missing.xlsx" "$wrong_ext" "$linked" "$comma" "$quote"; do
  reject_early "$bad_input"
done
reject_early "$workbook" unsupported-platform

if SMOKE_DOCKER_ARGV="$work/broken.argv" SMOKE_REAL_DOCKER="$real_docker" PATH="$work/bin:$PATH" \
  ./scripts/docker-convert.sh "$broken" >"$work/rejected.log" 2>&1; then
  fail "wrapper accepted a corrupt workbook"
fi
[[ -s $work/broken.argv ]] || fail "corrupt workbook was not tested in a container"
[[ $(sha256 "$workbook") == "$original_hash" ]] || fail "input workbook changed"
printf 'Docker smoke passed: both platforms, isolated runtime, immutable input, fresh outputs, invalid input rejection.\n'
