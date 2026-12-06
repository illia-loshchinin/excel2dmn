# Excel2DMN Docker Sandbox

After setup, put the workbook in the kit's `input/` folder and pass its filename:

```sh
docker compose run --rm convert "Rules.xlsx"
docker compose run --rm convert "Rules.xlsx" --out-dir "reports/month one"
```

With no override, results go to `output/Rules.dmn/run.*`. With the second command they go to
`output/reports/month one/run.*`. The output is always inside the kit. Each successful run
gets a new directory. No Bash, PowerShell script, Node.js, npm, or WSL shell required.
Use a local Docker Engine with the Compose plugin, or Docker Desktop in Linux container mode.
Check with `docker compose version`.

## One-time setup

### 1. Build the image locally

With Docker and Compose available, clone `main` for the latest development version
(not necessarily released):

```bash
git clone --branch main https://github.com/illia-loshchinin/excel2dmn.git
cd excel2dmn
```

**Optional: stable release.** Before building, switch to a published tag that includes
Docker Sandbox. Replace `RELEASE_TAG` with that tag. Skip this step to stay on `main`:

```bash
git switch --detach RELEASE_TAG
```

Then run the setup wizard (use Git Bash on Windows):

```bash
bash ./excel2dmn-sandbox.sh init
```

Press Enter to build the local image and Enter again to keep the default converter config.
Init runs Docker build, names the image `excel2dmn-sandbox:local`, prepares `input/` and
`output/`, and pins the image ID in `.env`. You do not need to edit `compose.yaml` or
`sandbox.config.json`. The first build usually downloads the base image and npm dependencies;
nothing is published. For automation, use `bash ./excel2dmn-sandbox.sh init --build`.

**Which file does what?**

- `Dockerfile` builds the image; init calls Docker using this file.
- `compose.yaml` defines the Sandbox mounts and isolation. Compose picks it up automatically
  when you run from the kit directory; no `-f` flag is needed.
- `.env` is managed by init. It pins the image ID and sets Unix UID/GID defaults when needed.
- `sandbox.config.json` holds converter options (for example `{"platform":"camunda8"}`).
  Leave it as `{}` for defaults, or pass `--config ./my-config.json` to init.

If you used a different local image tag, pass it with `init --local-image TAG`. For an update,
fetch the new tag or commit, check it out, and rerun init with the local build option.
Ordinary conversions do not rebuild or pull the image.

### 2. Run the converter

Use the commands at the top of this guide. No registry or TAR is needed when building on the
same computer.

### Alternatives: registry image or offline archive

Get a trusted Sandbox kit for your architecture (`amd64` for Intel/AMD, `arm64` for ARM64).
Open Bash in the kit directory (Git Bash on Windows), run `init` and choose the source,
or pass an explicit option for an unattended setup:

```bash
# Registry: substitute the approved full repository reference and digest.
bash ./excel2dmn-sandbox.sh init --image "REGISTRY/PROJECT/excel2dmn@sha256:DIGEST"

# Offline: use the tar, checksum manifest and image-ID file from the verified kit.
bash ./excel2dmn-sandbox.sh init --archive ./excel2dmn-image.tar
```

Verify the kit's signature or externally supplied checksum before using it. The offline
initializer checks the tar against the kit manifest before loading it. For a separate tar,
supply its trusted `--sha256 HASH` and `--image-id sha256:ID` values. If a registry requires
authentication, sign in with Docker before running init.

Init saves the local image ID in `.env` and prepares `input/` and `output/`. Add
`--config ./my-config.json` to install your own converter settings; a replaced config gets
a backup. If omitted, init keeps the current config or creates defaults. Re-run init to
change the image. No pull or load is needed on routine conversions.

Use a dedicated local folder you control, not a remote Docker context, globally writable
directory, or `DOCKER_HOST`.

## Batch conversion

Put multiple workbooks under `input/monthly/`, then run:

```sh
docker compose run --rm convert --input-dir "monthly" --out-dir "reports"
```

Use `--input-dir .` for all workbooks directly in `input/`. It processes `.xlsx` files
non-recursively, skips Excel lock files, and writes each workbook to its own
`output/reports/<workbook>.dmn/run.*` directory. Successful conversions are retained even
if another workbook fails; the command then exits nonzero and prints a summary.

## Choose Camunda or other converter settings

The included `sandbox.config.json` is `{}`: all converter defaults, including Camunda 7.
Edit this trusted JSON file once to set persistent options. Override the platform for
one run with `--platform camunda8`.

The direct Compose mode can read the entire dedicated `input/` folder, not only the selected
file. Keep unrelated files out of `input/` and `output/`. The config and input folder are
read-only. The container runs without networking, root, or image pulls. It writes through
a temporary directory and publishes a new `run.*` folder only on success. Use a trusted
local kit and workbook; isolation is not a guarantee for hostile files.

## Arbitrary host paths (optional Bash launcher)

To work with a file outside the kit or choose an output directory anywhere on the host,
use the same launcher from Git Bash on Windows, Bash on Linux or macOS:

```bash
bash ./excel2dmn-sandbox.sh "/work/Rules.xlsx" --out-dir "/work/DMN exports"
```

Without `--out-dir`, it writes to `Rules.dmn/run.*` beside the Excel. This uses the
`convert-file` Compose service, which mounts only the chosen workbook and config read-only,
plus the selected output folder. It does not expose the kit's `input/` folder.

## Full CLI: same commands as npm

Use `docker compose run --rm cli` in place of `excel2dmn`. It runs the same executable
and passes every CLI argument unchanged. The shorter `convert` service is still available
for one workbook or a batch, but does not expose all CLI flags.

```sh
docker compose run --rm cli --help
docker compose run --rm cli --version
docker compose run --rm cli convert "/input/Rules.xlsx" --out-dir /output --platform camunda8 --json --analyze
docker compose run --rm cli convert "/input/Rules.xlsx" --validate-only
docker compose run --rm cli import "/input/Rules.dmn" --out "/output/Rules.xlsx"
docker compose run --rm cli init --name "Shipping Rates" --out "/output/Starter_DMN.xlsx"
docker compose run --rm cli config --defaults --out "/output/defaults.json"
docker compose run --rm cli config
```

In this mode, host `input/` is `/input` (read-only), host `output/` is `/output` (writable),
and the working directory is `/output`. Set `--out-dir` or `--out` for operations that
would otherwise write next to the read-only input. Pass `--config /sandbox.config.json`
to use the kit settings explicitly, or `--config /input/custom.json` for another file.
Do not add `-T` for the interactive `config` wizard; use `--defaults` in automated jobs.
In Git Bash on Windows, prefix full-CLI commands that use container paths with
`MSYS2_ARG_CONV_EXCL='*'` to prevent Git Bash from rewriting `/input` or `/output`.

It is a one-off container, not a server. No service needs to stay running, and the same
no-network, read-only root and non-root settings apply. Only the input and configuration
are read-only; outputs use the requested CLI filenames, so choose new paths for
commands that can overwrite results.

## Advanced: run with plain Docker

Create a **new empty output directory** on the host. Replace the uppercase placeholders with
absolute paths, the same numeric UID:GID described above, and the approved image reference.
On Windows use paths such as `C:\Work\Rules.xlsx` and `C:\Work\rules-dmn`. Run the following
as one line in your terminal. If using Git Bash, prefix the raw command with
`MSYS2_ARG_CONV_EXCL='*'` so it preserves the Linux paths inside the container:

```sh
docker run --rm --pull=never --init --user "UID:GID" --network none --read-only --cap-drop ALL --security-opt=no-new-privileges=true --memory 768m --pids-limit 64 --cpus 1.0 --env NODE_OPTIONS=--max-old-space-size=512 --mount "type=bind,src=EXCEL_ABSOLUTE_PATH,dst=/input/workbook.xlsx,readonly" --mount "type=bind,src=NEW_OUTPUT_DIRECTORY,dst=/output" "IMAGE_BY_DIGEST_OR_ID" convert /input/workbook.xlsx --out-dir /output
```

Camunda 7 is the default. Add `--platform camunda8` **after the image name** to override it.
For a custom config, add this Docker option **before the image name**:

```text
--mount "type=bind,src=CONFIG_ABSOLUTE_PATH,dst=/input/config.json,readonly"
```

Then add `--config /input/config.json` **after the image name**, at the end of the command.
The config is optional and may set the platform; an explicit `--platform` overrides it.
Only the workbook, the optional trusted config and the output folder are visible from the
host. Use local paths without commas, double quotes or line breaks. Do not mount a home
directory, project root or Docker socket. Use output only after a successful exit. Container
isolation reduces access; it does not authorize an image or data under workplace policy.

## Verification before a workstation rollout

Linux CI tests Compose and raw Docker on amd64 and arm64 using a reloaded offline image.
Windows CI verifies arguments and drive paths in Git Bash with a Docker stub. It does
not substitute for a full Docker Desktop run on the target.
Use the repository's synthetic workbook, `test/fixtures/shipping_rates_DMN.xlsx`, for a
workstation smoke test. Put it in `input/` and run the two Compose commands above with
its filename. Also try the Bash launcher if you use it. Record Docker version and image ID and confirm
distinct results and unchanged input. CI bundles are test artifacts, not signed releases.
