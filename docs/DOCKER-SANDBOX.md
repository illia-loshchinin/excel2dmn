# Excel2DMN Docker Sandbox

Pick a workbook on each run. After setup, the same Bash launcher runs the Compose service
on Windows (Git Bash), macOS, and Linux:

```bash
bash ./excel2dmn-sandbox.sh "Rules.xlsx"
bash ./excel2dmn-sandbox.sh "Rules.xlsx" --out-dir "DMN exports"
```

On Windows you can also pass a full drive path, for example `"C:/Work/Rules.xlsx"`.

By default, `Rules.xlsx` writes to `Rules.dmn/run.*` beside the Excel. With an output override,
it writes to `DMN exports/run.*`. Each successful run gets a new directory. If the selected
output folder does not exist, the launcher creates it if its parent exists. Do not select
an output folder that contains the workbook or Sandbox kit. Paths with spaces are supported.

No Node.js, npm, or WSL shell required. Use a local Docker Engine with the Compose plugin
or Docker Desktop in Linux container mode. Check with `docker compose version`.

## One-time setup

Get the verified Sandbox kit for your architecture: `amd64` for Intel/AMD or `arm64` for ARM64,
including Apple Silicon. Keep `compose.yaml`, `.env`, `sandbox.config.json`, and the dedicated
`output/` folder together. Open your terminal in that folder.

- **Offline kit:** After verifying the archive against the checksum or signature from your
  approved delivery channel, extract it and run `docker load -i excel2dmn-image.tar` once.
  The supplied `.env` already points to the exact image ID. An internal checksum manifest
  detects corruption; it is not itself a signature.
- **Registry:** Pull the approved `REGISTRY/PROJECT/excel2dmn@sha256:DIGEST` using `docker pull`
  and put that same reference in `.env` as `EXCEL2DMN_SANDBOX_IMAGE`. If you use a registry
  proxy, use the reference issued by its administrator. Set up the kit from a trusted copy.
- **From source, for development:** Run `docker build -t excel2dmn:local .`, set
  `EXCEL2DMN_SANDBOX_IMAGE=excel2dmn:local` in a local `.env`, and create `output/` once.

On Linux, set `EXCEL2DMN_UID` and `EXCEL2DMN_GID` in `.env` to the numbers from `id -u` and
`id -g` if they differ from 1000. On Docker Desktop try the kit defaults; if macOS refuses
to write, set your numeric IDs the same way. Use a dedicated local folder you control.
Do not use a remote Docker context, a globally writable directory, or `DOCKER_HOST`.

## Choose Camunda or other converter settings

The included `sandbox.config.json` is `{}`: all converter defaults, including Camunda 7.
Edit this trusted JSON file once to set persistent options. Override the platform for
one run with `--platform camunda8`.

## Use Compose directly (no host script)

You can also run `docker compose run --rm convert` from the kit. It uses local
`input.xlsx` and `output/` by default. For direct Compose automation, set
`EXCEL2DMN_INPUT_FILE` and `EXCEL2DMN_OUTPUT_DIR` to your own paths in the shell or `.env`.
With direct Compose, create the output directory first. The launchers above do not require
editing `.env` for each run.

`compose.yaml` contains the isolation settings. It mounts the workbook and config read-only,
mounts only the dedicated output folder for writes, and runs without networking, root,
or image pulls. It does not publish ports or start a service that stays running. It creates
results in a temporary directory, then publishes them on success. Use only `run.*` folders
as results. The container can access previous exports still in `output/`; keep unrelated
files out of it. Isolation reduces access but is not a guarantee for hostile files.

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
workstation smoke test. Run the Bash launcher twice, once with the default destination
and once with a custom output folder. Record Docker version and image ID and confirm
distinct results and unchanged input. CI bundles are test artifacts, not signed releases.
