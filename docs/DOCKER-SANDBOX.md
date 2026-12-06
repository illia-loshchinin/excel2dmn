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

Get the verified Sandbox kit for your architecture: `amd64` for Intel/AMD or `arm64` for ARM64,
including Apple Silicon. Keep `compose.yaml`, `.env`, `sandbox.config.json`, and the dedicated
`input/` and `output/` folders together. Open your terminal in that folder.

- **Offline kit:** After verifying the archive against the checksum or signature from your
  approved delivery channel, extract it and run `docker load -i excel2dmn-image.tar` once.
  The supplied `.env` already points to the exact image ID. An internal checksum manifest
  detects corruption; it is not itself a signature.
- **Registry:** Pull the approved `REGISTRY/PROJECT/excel2dmn@sha256:DIGEST` using `docker pull`
  and put that same reference in `.env` as `EXCEL2DMN_SANDBOX_IMAGE`. If you use a registry
  proxy, use the reference issued by its administrator. Set up the kit from a trusted copy.
- **From source, for development:** Run `docker build -t excel2dmn:local .`, set
  `EXCEL2DMN_SANDBOX_IMAGE=excel2dmn:local` in a local `.env`, and create `input/` and `output/` once.

On Linux, set `EXCEL2DMN_UID` and `EXCEL2DMN_GID` in `.env` to the numbers from `id -u` and
`id -g` if they differ from 1000. On Docker Desktop try the kit defaults; if macOS refuses
to write, set your numeric IDs the same way. Use a dedicated local folder you control.
Do not use a remote Docker context, a globally writable directory, or `DOCKER_HOST`.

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
