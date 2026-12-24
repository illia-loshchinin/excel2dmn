#!/usr/bin/env bash
# Real Docker Desktop acceptance for exact v1.1.0 candidate. Run from Git Bash on Windows or Bash on macOS.
# No npm, Python, sudo, credentials, or real workbooks are needed.
set -Eeuo pipefail

candidate=caab10b8547879a762fd9492322071daf5bebbb6
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
case "$(uname -s)" in
  MINGW*|MSYS*) host=Windows; export MSYS2_ARG_CONV_EXCL='*'
    export MSYS2_ENV_CONV_EXCL='EXCEL2DMN_INPUT_FILE;EXCEL2DMN_OUTPUT_DIR'
    export COMPOSE_CONVERT_WINDOWS_PATHS=0 ;;
  Darwin) host=macOS ;;
  *) echo 'This acceptance gate requires Windows Git Bash or macOS Bash on a real Docker Desktop host.' >&2; exit 2 ;;
esac
test -z "${DOCKER_HOST:-}" || { echo 'Unset DOCKER_HOST first.' >&2; exit 2; }
# The launcher uses these variables itself; refuse stale external overrides.
for var in EXCEL2DMN_SANDBOX_IMAGE EXCEL2DMN_UID EXCEL2DMN_GID EXCEL2DMN_INPUT_FILE EXCEL2DMN_OUTPUT_DIR COMPOSE_FILE COMPOSE_ENV_FILES; do
  test -z "${!var:-}" || { echo "Unset $var first." >&2; exit 2; }
done
test -z "${DOCKER_CONTEXT:-}" || { echo 'Unset DOCKER_CONTEXT and select the local Desktop context first.' >&2; exit 2; }
context=$(docker context show | tr -d '\r')
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}' | tr -d '\r')
case "$host:$endpoint" in
  Windows:npipe:////./pipe/dockerDesktopLinuxEngine|Windows:npipe:////./pipe/docker_engine|macOS:unix:///*) ;;
  *) echo 'Select the local Docker Desktop Linux container context.' >&2; exit 2 ;;
esac
engine=$(docker --context "$context" info --format '{{.OperatingSystem}} | {{.OSType}} | {{.Architecture}}' | tr -d '\r')
case "$engine" in *'Docker Desktop'*'| linux |'*) ;; *) echo "Not a Docker Desktop Linux engine: $engine" >&2; exit 2 ;; esac
# Preserve an existing local tag. If necessary use a unique test-only image and the
# documented local-image initialization path; report that init --build was not exercised.
setup=build
tag=excel2dmn-sandbox:local
if docker --context "$context" image inspect "$tag" >/dev/null 2>&1; then
  setup=local-image
  tag="excel2dmn-qa:sandbox-$(date +%s)-$$"
  if docker --context "$context" image inspect "$tag" >/dev/null 2>&1; then
    echo 'Unexpected QA tag collision; nothing was changed.' >&2
    exit 2
  fi
fi
git -C "$root" cat-file -e "$candidate^{commit}"
test "$(git -C "$root" rev-parse "$candidate")" = "$candidate"
work=$(mktemp -d "$HOME/excel2dmn-desktop-qa.XXXXXXXX")
mkdir "$work/QA kit with spaces"
kit="$work/QA kit with spaces"
log="$work/desktop-qa.log"
echo "Report: $log (synthetic only; review local path details before sharing)"
exec > >(tee "$log") 2>&1
trap 'rc=$?; echo "RESULT: FAIL (status $rc, line $LINENO)"; exit "$rc"' ERR
echo "Host: $host $(uname -m)"
echo "Source: $candidate"
echo "Context: $context"
echo "Engine: $engine"
docker version --format '{{.Client.Version}} / {{.Server.Version}}'
docker compose version
git -C "$root" archive "$candidate" | tar -xf - -C "$kit"
cd "$kit"
export COMPOSE_PROJECT_NAME="excel2dmn-qa-$(date +%s)-$$"
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | awk '{print $1}'
  else shasum -a 256 < "$1" | awk '{print $1}'; fi
}
compose() { docker --context "$context" compose run --rm -T "$@"; }
must_fail() {
  local rc=0
  "$@" || rc=$?
  test "$rc" -eq 1
}
count_dmn() { find "$1" -name '*.dmn' -type f | wc -l | tr -d '[:space:]'; }
one_dmn() { test "$(count_dmn "$1")" = 1; }
no_pending() { test -z "$(find "$1" -name '.pending.*' -print)"; }

if [ "$setup" = build ]; then
  # Recheck just before init to avoid knowingly overwriting an existing user tag.
  if docker --context "$context" image inspect "$tag" >/dev/null 2>&1; then
    echo 'Local tag appeared during setup; do not overwrite it. Retry.' >&2; exit 2
  fi
  bash ./excel2dmn-sandbox.sh init --build
else
  echo 'Existing default tag preserved; testing isolated local build + init --local-image.'
  docker --context "$context" build --tag "$tag" .
  bash ./excel2dmn-sandbox.sh init --local-image "$tag"
fi
image=$(docker --context "$context" image inspect --format '{{.Id}}' "$tag" | tr -d '\r')
grep -Fq "EXCEL2DMN_SANDBOX_IMAGE=$image" .env
echo "Image: $image"
cp test/fixtures/shipping_rates_DMN.xlsx "input/Shipping Rates.xlsx"
original=$(sha256 "input/Shipping Rates.xlsx")
config=$(sha256 sandbox.config.json)

# The user-facing command and platform override, including filenames and folders with spaces.
compose convert "Shipping Rates.xlsx"
compose convert "Shipping Rates.xlsx" --out-dir "reports/month one" --platform camunda8
one_dmn "output/Shipping Rates.dmn"
one_dmn "output/reports/month one"
c7=$(find "output/Shipping Rates.dmn" -name SHIPPING_RATES.dmn -type f)
c8=$(find "output/reports/month one" -name SHIPPING_RATES.dmn -type f)
test -s "$c7"; test -s "$c8"
grep -Fq 'id="SHIPPING_RATES"' "$c7"
if grep -Fq 'executionPlatform="Camunda Cloud"' "$c7"; then echo "C7 output claims Camunda Cloud" >&2; exit 1; fi
grep -Fq 'id="SHIPPING_RATES"' "$c8"
grep -Fq 'executionPlatform="Camunda Cloud"' "$c8"
test "$(sha256 "input/Shipping Rates.xlsx")" = "$original"

# Full CLI uses container paths; MSYS argument rewriting disabled above.
test "$(compose cli --version | tr -d '\r')" = 1.1.0
compose cli --help
compose cli convert "/input/Shipping Rates.xlsx" --out /output/explicit.dmn
cmp "$c7" output/explicit.dmn
compose cli init --out /output/starter.xlsx --name 'QA example'
test -s output/starter.xlsx
must_fail compose cli init --out /output/starter.xlsx
compose cli import /output/explicit.dmn --out /output/imported.xlsx
test -s output/imported.xlsx
compose cli config --defaults --out /output/defaults.json
test -s output/defaults.json

# A fixture outside the kit is mounted individually by the installed launcher.
mkdir "$work/External files"
cp "input/Shipping Rates.xlsx" "$work/External files/External Rules.xlsx"
bash ./excel2dmn-sandbox.sh "$work/External files/External Rules.xlsx" --out-dir "$work/External files/DMN exports" --platform camunda8
one_dmn "$work/External files/DMN exports"
test "$(sha256 "$work/External files/External Rules.xlsx")" = "$original"

# Generate only synthetic invalid FEEL using ExcelJS *inside the actual sandbox*.
compose --entrypoint node cli -e '
const ExcelJS = require("/app/node_modules/exceljs");
(async () => {
  const b = new ExcelJS.Workbook();
  const rows = [
    ["policy","id","input","output"],
    ["FIRST","BAD","amount * * 1","res"],
    [null,null,"integer","integer"],
    [null,null,"L","R"],
    [null,null,"> 5 >","if true then"]
  ];
  const bad = b.addWorksheet("Bad DMN"); rows.forEach(r => bad.addRow(r));
  const good=b.addWorksheet("Good DMN");
  [["policy","id","input","output"],["FIRST","VALID","amount","res"],[null,null,"integer","string"],[null,null,"L","R"],[null,null,"> 5","\"ok\""]].forEach(r=>good.addRow(r));
  await b.xlsx.writeFile("/output/bad syntax.xlsx");
})().catch(e=>{ console.error(e); process.exit(1); });'
mkdir "input/batch sources"
cp "output/bad syntax.xlsx" "input/batch sources/Bad.xlsx"
cp "input/Shipping Rates.xlsx" "input/batch sources/A.xlsx"
cp "input/Shipping Rates.xlsx" "input/batch sources/B.XLSX"
cp "input/Shipping Rates.xlsx" 'input/batch sources/~$locked.xlsx'
bad_hash=$(sha256 "input/batch sources/Bad.xlsx")
rc=0
compose convert --input-dir "batch sources" --out-dir batch > "$work/batch.log" 2>&1 || rc=$?
cat "$work/batch.log"
test "$rc" -eq 1
grep -Fq 'Workbook: Bad.xlsx' "$work/batch.log"
grep -Eq '\[Bad DMN!C2\].*invalid FEEL syntax at character [0-9]+' "$work/batch.log"
grep -Fq 'Batch: 2 succeeded, 1 failed.' "$work/batch.log"
one_dmn output/batch/A.dmn
one_dmn output/batch/B.dmn
test "$(count_dmn output/batch)" = 2
no_pending output
test "$(sha256 "input/batch sources/Bad.xlsx")" = "$bad_hash"
must_fail compose convert "Shipping Rates.xlsx" --out-dir ../escape
test ! -e escape

# Observe actual Linux runtime security settings from a container using the same Compose service.
compose --entrypoint node cli -e '
const a=require("node:assert/strict"), f=require("node:fs"), os=require("node:os");
a.notEqual(process.getuid(),0);
const s=f.readFileSync("/proc/self/status","utf8");
a.match(s,/^CapEff:\s+0+$/m); a.match(s,/^NoNewPrivs:\s+1$/m);
a.ok(Object.keys(os.networkInterfaces()).every(n=>n==="lo"),"external network interface");
const mounts=f.readFileSync("/proc/self/mountinfo","utf8").trim().split("\n").map(l=>l.split(" "));
for(const p of ["/","/input","/sandbox.config.json"]) {
  const m=mounts.find(x=>x[4]===p); a.ok(m?.[5].split(",").includes("ro"),p+" not read-only");
}
f.writeFileSync("/output/security-probe.txt","sandbox checks passed\n",{flag:"wx"});
console.log("Runtime: non-root, no effective caps, no-new-privs, network isolated, root/input/config RO, output writable");
'
grep -Fq 'sandbox checks passed' output/security-probe.txt
test "$(sha256 "input/Shipping Rates.xlsx")" = "$original"
test "$(sha256 sandbox.config.json)" = "$config"
echo "RESULT: PASS $host $candidate setup=$setup"
if [ "$setup" = local-image ]; then echo "LIMITATION: init --build not exercised because the user already had the fixed default image tag."; fi
echo "Report and synthetic test kit retained at $work; no unrelated files or images removed."
