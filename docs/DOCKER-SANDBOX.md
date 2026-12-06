# Excel2DMN Docker Sandbox

The converter, Node.js and all npm dependencies run inside a Linux container. No host Node.js,
npm, backend, Docker Compose, or WSL shell required for the Windows launcher.

| Host    | Launcher                                | Docker                                             |
| ------- | --------------------------------------- | -------------------------------------------------- |
| Windows | Windows PowerShell 5.1+ or PowerShell 7 | Local Docker Desktop in Linux container mode       |
| macOS   | POSIX shell                             | Local Docker Desktop with permitted file sharing   |
| Linux   | POSIX shell                             | Local Unix-socket engine, standard UID/GID mapping |

Select `linux/amd64` for Intel/AMD or `linux/arm64` for ARM64 (including Apple Silicon).
Do not use a remote Docker context or `DOCKER_HOST`. Rootless/userns-remapped engines are not
supported. Use the organization's approved Docker installation, image and workbook location.

## Install the image once

Choose one delivery method. Keep the approved launcher files in a directory you can use again.

**Registry.** Get the approved repository and digest from your maintainer. Check the image's
signature or your organization's registry admission policy before use. Pull the approved
architecture from the approved registry. For example, use the actual value in place of
`REGISTRY/PROJECT/excel2dmn@sha256:DIGEST`:

```sh
docker pull REGISTRY/PROJECT/excel2dmn@sha256:DIGEST
```

Use the same full digest reference as the image value below. Maintainers can promote the
tested architecture-specific image by ID to the approved internal registry and provide
the resulting registry digest; do not rebuild it on a workstation.

**Offline.** Get the verified bundle for your architecture. Verify its detached checksum or
signature via your approved channel **before extracting or running any files**. The included
`SHA256SUMS` manifest can check accidental corruption but is not a signature. In the verified
bundle directory, import the image and read the ID stored in `image-id.txt`:

```sh
docker load -i excel2dmn-image.tar
```

Use the full ID from `image-id.txt` as the image value. Neither launcher pulls, builds, or
speaks to a registry during conversion.

## Run a conversion

On Windows, with PowerShell opened in the verified launcher directory:

```powershell
# For an offline bundle. For a registry installation use the approved repository@sha256 value.
$image = (Get-Content -LiteralPath .\image-id.txt -Raw).Trim()
.\docker-convert.ps1 'C:\Work\Shipping rules.xlsx' camunda8 -Image $image
```

On macOS or Linux:

```sh
# For an offline bundle. For a registry installation use the approved repository@sha256 value.
export EXCEL2DMN_SANDBOX_IMAGE="$(cat image-id.txt)"
sh ./docker-convert.sh '/path/to/Shipping rules.xlsx' camunda8
```

For registry delivery, set that variable to the same full digest reference used to pull the
image, not to a mutable tag. Leaving it unset uses the developer-only `excel2dmn:local` image
built from the trusted source checkout. Do not use that fallback for installed workstations.

Omit the platform argument for Camunda 7. The launcher prints a new `*.dmn.*` directory next
to the workbook. Use the results only on successful exit; failed runs can leave partial
output. No existing export is reused. Use a user-controlled, writable directory on a local
drive, not a shared writeable directory, network drive, symlink or junction. Windows output
inherits the parent ACL. Windows also rejects square brackets and alternate data streams;
both launchers reject commas, double quotes and line breaks in mount paths.

One read-only workbook and one fresh writable directory are mounted. The container runs
without network access, without root and with resource limits. This limits access; it does
not certify a workbook or authorize an image under workplace policy. Do not use hostile
inputs or send sensitive files to public CI.

## Verification before a workstation rollout

Linux CI runs real Docker on amd64 and arm64 and verifies archive save, load and reuse by ID.
Windows CI checks script syntax and native arguments with a Docker stub. Full Docker Desktop
verification requires the target setup.
Run `scripts/docker-desktop-smoke.ps1 -Image <approved image ID or repository digest>` from the
source checkout on a Windows machine with a preinstalled image. It uses only a bundled
synthetic workbook. Repeat the two sample conversions on a Mac with Docker Desktop, confirming
read-only input, unique output folders and both Camunda variants. Record host, Docker version,
architecture and image ID. CI bundles are test artifacts, not signed production releases.
