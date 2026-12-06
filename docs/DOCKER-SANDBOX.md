# Excel2DMN Docker Sandbox

`docker run` is the primary interface. The same Linux image and container paths work on
Windows, Linux and macOS. No host Node.js, npm, WSL shell, or wrapper script is required.

- **Windows:** Local Docker Desktop in Linux container mode. Use `1000:1000` for `--user`.
- **Linux/macOS:** Approved local Docker with standard UID/GID mapping. Use the numeric
  values from `id -u` and `id -g` for `--user`.

Choose `linux/amd64` for Intel/AMD or `linux/arm64` for ARM64, including Apple Silicon.
Use the organization's approved local Docker engine. Check the context before running:
bind source paths refer to the Docker host. Do not use a remote context or `DOCKER_HOST`.

## Get the image once

For a registry, use the approved **registry hostname, repository path and digest**. For a
bank proxy, use the path it assigns rather than guessing how it rewrites the upstream path.
A pull-through proxy only retrieves an image if that image exists at a supported, permitted
upstream. Once the approved image has been published, the source checkout is not needed:

```sh
docker pull "REGISTRY/PROJECT/excel2dmn@sha256:DIGEST"
```

For offline delivery, first verify the bundle against the checksum or signature from your
approved delivery channel, then extract it and run `docker load -i excel2dmn-image.tar`.
Use the image ID in `image-id.txt`. A checksum inside the bundle is not a signature.
The registry publication is a separate release step. CI artifacts are test builds.

## Convert an Excel workbook

Create a **new empty output directory** on the host. Replace the uppercase placeholders with
absolute paths, the numeric user from the table, and the same image reference used above.
On Windows use paths such as `C:\Work\Rules.xlsx` and `C:\Work\rules-dmn`. Run the following
as one line in PowerShell, bash or zsh:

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

## Optional launchers

The PowerShell and POSIX wrappers prepare a new output directory automatically. They are a
convenience for the built-in config, not required for the image. Use raw Docker above for a
custom config. The launchers accept an immutable repository digest or local image ID:

```powershell
$image = (Get-Content -LiteralPath .\image-id.txt -Raw).Trim()
.\docker-convert.ps1 'C:\Work\Rules.xlsx' camunda8 -Image $image
```

```sh
EXCEL2DMN_SANDBOX_IMAGE="$(cat image-id.txt)" sh ./docker-convert.sh '/path/to/Rules.xlsx' camunda8
```

For registry delivery substitute the approved digest reference for the value from
`image-id.txt`. The mutable `excel2dmn:local` default is for source checkout development only.

## Verification before a workstation rollout

Linux CI runs raw Docker with a read-only config, and verifies archive restore by ID on amd64
and arm64.
Windows CI checks script syntax and native arguments with a Docker stub. Full Docker Desktop
verification requires the target setup.
Run `scripts/docker-desktop-smoke.ps1 -Image <approved image ID or repository digest>` from the
source checkout on a Windows machine with a preinstalled image. It uses only a bundled
synthetic workbook. Repeat the two sample conversions on a Mac with Docker Desktop, confirming
read-only input, unique output folders and both Camunda variants. Record host, Docker version,
architecture and image ID. CI bundles are test artifacts, not signed production releases.
