#!/bin/sh
set -eu

fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
usage() { printf 'Usage: %s <input.xlsx> [--out-dir <folder>] [--platform camunda7|camunda8]\n' "$0"; init_usage; }

windows=false
case "$(uname -s)" in
    MINGW*|MSYS*)
        windows=true
        # Compose is a native Windows process. Pass drive paths, not MSYS paths.
        export MSYS2_ARG_CONV_EXCL='*'
        export MSYS2_ENV_CONV_EXCL='EXCEL2DMN_INPUT_FILE;EXCEL2DMN_OUTPUT_DIR'
        export COMPOSE_CONVERT_WINDOWS_PATHS=0
        ;;
esac
root=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd -P)

check_engine() {
    uid= gid=
    [ -z "${DOCKER_HOST:-}" ] || fail "Unset DOCKER_HOST and select a local Docker context."
    cr=$(printf '\r')
    context=$(docker context show) || fail "Cannot read Docker context."
    context=${context%"$cr"}
    case "$context" in ''|-*|*[!a-zA-Z0-9._-]*) fail "Invalid Docker context name." ;; esac
    endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}') || fail "Cannot inspect Docker context."
    endpoint=${endpoint%"$cr"}
    if "$windows"; then
        case "$endpoint" in
            npipe:////./pipe/dockerDesktopLinuxEngine|npipe:////./pipe/docker_engine) ;;
            *) fail "Select a local Docker Desktop Linux context." ;;
        esac
    else
        case "$endpoint" in unix:///*) socket=${endpoint#unix://} ;; *) fail "Use a local Docker Unix socket." ;; esac
        [ -S "$socket" ] || fail "The local Docker socket is unavailable."
        uid=$(id -u)
        [ "$uid" -ne 0 ] || fail "Run without sudo."
        gid=$(id -g)
    fi
    engine=$(docker --context "$context" info --format '{{.OSType}} {{json .SecurityOptions}}')
    case "$engine" in linux\ *) ;; *) fail "Use a Linux container engine." ;; esac
    case "$engine" in *name=rootless*|*name=userns*) fail "This launcher needs standard UID/GID mapping." ;; esac
}

init_usage() {
    printf '%s\n' "Usage: $0 init [--build | --local-image TAG] [--config FILE]" \
        "       $0 init --image REGISTRY/IMAGE@sha256:DIGEST [--config FILE]" \
        "       $0 init --archive excel2dmn-image.tar [--config FILE]" \
        "       $0 init --archive FILE --sha256 HASH --image-id sha256:ID [--config FILE]"
}

is_id() {
    case "$1" in *"$cr"*|*"$newline"*) return 1 ;; esac
    printf '%s\n' "$1" | grep -Eq '^sha256:[0-9a-f]{64}$'
}

choose_image_source() {
    default=1
    if [ ! -f "$root/Dockerfile" ]; then
        if [ -f "$root/excel2dmn-image.tar" ]; then default=2; else default=4; fi
    fi
    choice=$default
    if [ -t 0 ] && [ -t 1 ]; then
        printf '%s\n' 'Choose how to set up Excel2DMN Sandbox:' \
            '  1. Build the image locally from this checkout' \
            '  2. Load a verified offline TAR' \
            '  3. Pull an approved registry image by digest' \
            '  4. Use an existing local image'
        while :; do
            printf 'Image source [%s]: ' "$default"
            IFS= read -r answer || fail "Setup cancelled."
            choice=${answer:-$default}
            case "$choice" in 1|2|3|4) break ;; *) printf 'Choose 1, 2, 3 or 4.\n' >&2 ;; esac
        done
        case "$choice" in
            2)
                printf 'Archive path [excel2dmn-image.tar from this kit]: '
                IFS= read -r archive || fail "Setup cancelled."
                ;;
            3)
                printf 'Registry image (repository@sha256:digest): '
                IFS= read -r image || fail "Setup cancelled."
                [ -n "$image" ] || fail "A registry digest is required."
                ;;
            4)
                printf 'Local image [excel2dmn-sandbox:local]: '
                IFS= read -r local_image || fail "Setup cancelled."
                ;;
        esac
        if [ -z "$config" ]; then
            printf 'Config JSON path [Enter to keep current/default settings]: '
            IFS= read -r config || fail "Setup cancelled."
        fi
    fi
    case "$choice" in
        1) build=true ;;
        2) archive=${archive:-$root/excel2dmn-image.tar} ;;
        4) local_image=${local_image:-excel2dmn-sandbox:local} ;;
    esac
}

initialize() {
    image= local_image= archive= config= hash= expected=
    build=false
    while [ "$#" -gt 0 ]; do
        case "$1" in
            -h|--help) init_usage; exit 0 ;;
            --build) ! "$build" || fail "Pass --build once."; build=true; shift; continue ;;
        esac
        [ "$#" -ge 2 ] && [ -n "$2" ] || { init_usage >&2; exit 2; }
        case "$1" in
            --image) [ -z "$image" ] || fail "Pass one registry image."; image=$2 ;;
            --local-image) [ -z "$local_image" ] || fail "Pass one local image."; local_image=$2 ;;
            --archive) [ -z "$archive" ] || fail "Pass one image archive."; archive=$2 ;;
            --config) [ -z "$config" ] || fail "Pass one config file."; config=$2 ;;
            --sha256) [ -z "$hash" ] || fail "Pass one archive checksum."; hash=$2 ;;
            --image-id) [ -z "$expected" ] || fail "Pass one expected image ID."; expected=$2 ;;
            *) init_usage >&2; exit 2 ;;
        esac
        shift 2
    done
    [ -f "$root/compose.yaml" ] || fail "Keep compose.yaml beside this launcher."
    if ! "$build" && [ -z "$image$archive$local_image" ]; then
        [ -z "$hash$expected" ] || fail "Archive checksum options require --archive."
        choose_image_source
    fi
    [ -z "${EXCEL2DMN_SANDBOX_IMAGE:-}" ] || fail "Unset EXCEL2DMN_SANDBOX_IMAGE so .env controls the kit."
    if [ -n "$config" ]; then
        [ -f "$config" ] && [ -r "$config" ] && [ ! -L "$config" ] || fail "Use a readable config file."
    fi
    [ ! -L "$root/.env" ] && [ ! -L "$root/sandbox.config.json" ] || fail "Use ordinary kit settings, not symlinks."
    for directory in "$root/input" "$root/output"; do
        [ ! -L "$directory" ] || fail "Kit input and output directories must not be symlinks."
        if [ -e "$directory" ] && [ ! -d "$directory" ]; then fail "The kit path is not a directory."; fi
    done
    check_engine
    docker --context "$context" compose version >/dev/null || fail "Docker Compose is required."
    newline='
'
    if "$build"; then
        [ -z "$image$archive$local_image$hash$expected" ] || fail "Choose one image source: build, local, registry, or archive."
        [ -f "$root/Dockerfile" ] || fail "Local build requires the source checkout containing Dockerfile."
        image=excel2dmn-sandbox:local
        (cd -- "$root" && docker --context "$context" build --tag "$image" .)
    elif [ -n "$image" ]; then
        [ -z "$archive$local_image$hash$expected" ] || fail "Choose one image source: local, registry, or archive."
        case "$image" in *"$cr"*|*"$newline"*) fail "Invalid registry image." ;; esac
        printf '%s\n' "$image" | grep -Eq '^[a-z0-9][a-z0-9._:/-]*/[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}$' ||
            fail "Pass an approved registry/repository@sha256:digest, not a mutable tag."
        docker --context "$context" pull "$image"
    elif [ -n "$archive" ]; then
        [ -z "$local_image" ] || fail "Choose one image source: local, registry, or archive."
        if "$windows"; then archive=$(cygpath -au "$archive"); fi
        case "$archive" in /*) ;; *) archive=$PWD/$archive ;; esac
        [ -f "$archive" ] && [ -r "$archive" ] && [ ! -L "$archive" ] || fail "Use a readable image archive."
        if [ -z "$hash$expected" ]; then
            [ "${archive##*/}" = excel2dmn-image.tar ] || fail "For a custom archive, pass --sha256 and --image-id."
            manifest=${archive%/*}/SHA256SUMS
            metadata=${archive%/*}/image-id.txt
            [ -f "$manifest" ] && [ -f "$metadata" ] || fail "The offline kit metadata is missing."
            hash=$(awk '$2=="excel2dmn-image.tar" { if (seen++) exit 2; print $1 } END { if (!seen) exit 3 }' "$manifest") ||
                fail "The offline kit checksum is missing or ambiguous."
            expected=$(cat -- "$metadata")
            expected=${expected%"$cr"}
        fi
        case "$hash" in *"$cr"*|*"$newline"*) fail "Invalid archive checksum." ;; esac
        printf '%s\n' "$hash" | grep -Eq '^[0-9a-f]{64}$' && is_id "$expected" ||
            fail "Provide a SHA-256 checksum and full Docker image ID."
        if command -v sha256sum >/dev/null 2>&1; then
            actual=$(sha256sum < "$archive")
        else
            actual=$(shasum -a 256 < "$archive")
        fi
        [ "${actual%% *}" = "$hash" ] || fail "Archive checksum mismatch; nothing was loaded."
        if "$windows"; then archive=$(cygpath -am "$archive"); fi
        docker --context "$context" image load -i "$archive"
        image=$expected
    else
        [ -z "$hash$expected" ] || fail "Archive checksum options require --archive."
        image=$local_image
        case "$image" in *"$cr"*|*"$newline"*) fail "Invalid local image reference." ;; esac
        printf '%s\n' "$image" | grep -Eq '^[a-z0-9][a-z0-9._:/@-]*$' || fail "Invalid local image reference."
    fi
    details=$(docker --context "$context" image inspect --format '{{.Id}} {{.Os}}' -- "$image") ||
        fail "The image is not installed. In a source checkout, run init --build."
    details=${details%"$cr"}
    id=${details%% *}
    is_id "$id" && [ "${details#* }" = linux ] || fail "Expected an installed Linux image."
    [ -z "$expected" ] || [ "$id" = "$expected" ] || fail "Image ID mismatch."

    umask 077
    mkdir -p -- "$root/input" "$root/output"
    envtmp=$(mktemp "$root/.env.init.XXXXXX")
    cfgtmp=
    trap 'rm -f -- "$envtmp"; if [ -n "$cfgtmp" ]; then rm -f -- "$cfgtmp"; fi' EXIT
    envsrc=/dev/null
    if [ -f "$root/.env" ]; then envsrc=$root/.env; fi
    awk -v id="$id" -v uid="$uid" -v gid="$gid" '
        /^[[:space:]]*(export[[:space:]]+)?EXCEL2DMN_SANDBOX_IMAGE[[:space:]]*[:=]/ { next }
        /^[[:space:]]*(export[[:space:]]+)?EXCEL2DMN_UID[[:space:]]*[:=]/ { has_uid=1 }
        /^[[:space:]]*(export[[:space:]]+)?EXCEL2DMN_GID[[:space:]]*[:=]/ { has_gid=1 }
        { print }
        END {
            print "EXCEL2DMN_SANDBOX_IMAGE=" id
            if (uid != "" && !has_uid) print "EXCEL2DMN_UID=" uid
            if (gid != "" && !has_gid) print "EXCEL2DMN_GID=" gid
        }
    ' "$envsrc" > "$envtmp"
    target=$root/sandbox.config.json
    if [ -n "$config" ] && ! cmp -s -- "$config" "$target"; then
        cfgtmp=$(mktemp "$root/.config.init.XXXXXX")
        cp -- "$config" "$cfgtmp"
        if [ -f "$target" ]; then
            backup=$(mktemp "$root/sandbox.config.backup.XXXXXX")
            cp -- "$target" "$backup"
            printf 'Previous config saved: %s\n' "$backup"
        fi
        mv -f -- "$cfgtmp" "$target"
    elif [ ! -e "$target" ]; then
        printf '{}\n' > "$target"
    fi
    mv -f -- "$envtmp" "$root/.env"
    printf 'Sandbox initialized: %s\n' "$root"
    printf '%s\n' 'Put an .xlsx in input/, then run: docker compose run --rm convert Rules.xlsx'
}

if [ "${1:-}" = init ]; then
    shift
    initialize "$@"
    exit 0
fi
case "${1:-}" in -h|--help) usage; exit 0 ;; '') usage >&2; exit 2 ;; esac
input=$1
shift
dest=
platform=
while [ "$#" -gt 0 ]; do
    [ "$#" -ge 2 ] || { usage >&2; exit 2; }
    case "$1" in
        --out-dir) [ -n "$2" ] && [ -z "$dest" ] || fail "Pass one non-empty output directory."; dest=$2 ;;
        --platform)
            [ -z "$platform" ] || fail "Pass one platform."
            case "$2" in camunda7|camunda8) platform=$2 ;; *) fail "Platform must be camunda7 or camunda8." ;; esac
            ;;
        *) usage >&2; exit 2 ;;
    esac
    shift 2
done

if "$windows"; then
    input=$(cygpath -au "$input")
    if [ -n "$dest" ]; then dest=$(cygpath -au "$dest"); fi
fi
case "$input" in /*) ;; *) input=$PWD/$input ;; esac
case "$input" in *.[xX][lL][sS][xX]) ;; *) fail "Input must be an .xlsx file." ;; esac
[ -f "$input" ] && [ -r "$input" ] && [ ! -L "$input" ] || fail "Input must be a readable regular file, not a symlink."
parent=$(CDPATH= cd -P -- "$(dirname -- "$input")" && pwd -P)
input=${parent%/}/${input##*/}
if [ -z "$dest" ]; then
    dest=${input%.*}.dmn
else
    case "$dest" in /*) ;; *) dest=$PWD/$dest ;; esac
fi
[ ! -L "$dest" ] || fail "Output must not be a symlink."
if [ -d "$dest" ]; then
    dest=$(CDPATH= cd -P -- "$dest" && pwd -P)
else
    base=${dest##*/}
    [ -n "$base" ] || fail "Output directory is invalid."
    parent=$(CDPATH= cd -P -- "$(dirname -- "$dest")" && pwd -P) || fail "The output folder's parent must exist."
    dest=${parent%/}/$base
fi
mount_input=$input
mount_dest=$dest
check_input=$input
check_dest=$dest
check_root=$root
if "$windows"; then
    mount_input=$(cygpath -am "$input")
    mount_dest=$(cygpath -am "$dest")
    mount_root=$(cygpath -am "$root")
    for path in "$mount_input" "$mount_dest" "$mount_root"; do
        case "$path" in [a-zA-Z]:/*) ;; *) fail "Use Windows drive paths, not UNC shares." ;; esac
        case "${path#??}" in *:*) fail "Use ordinary file paths, not alternate data streams." ;; esac
    done
    case "$mount_dest" in [a-zA-Z]:/) fail "Use a dedicated output folder, not a drive root." ;; esac
    check_input=$(printf '%s' "$mount_input" | tr '[:upper:]' '[:lower:]')
    check_dest=$(printf '%s' "$mount_dest" | tr '[:upper:]' '[:lower:]')
    check_root=$(printf '%s' "$mount_root" | tr '[:upper:]' '[:lower:]')
fi
case "$check_dest" in /) fail "Use a dedicated output folder." ;; esac
case "$check_input" in "$check_dest"/*) fail "The output folder must not include the workbook." ;; esac
case "$check_root" in "$check_dest"|"$check_dest"/*) fail "The output folder must not include the Sandbox kit." ;; esac
check_engine
if [ -n "$uid" ]; then export EXCEL2DMN_UID="$uid" EXCEL2DMN_GID="$gid"; fi
if [ ! -d "$dest" ]; then (umask 077; mkdir -- "$dest"); fi
[ -d "$dest" ] && [ -w "$dest" ] || fail "Output directory is not writable."
printf 'Output base: %s\n' "$mount_dest"
export EXCEL2DMN_INPUT_FILE="$mount_input" EXCEL2DMN_OUTPUT_DIR="$mount_dest"
set --
if [ -n "$platform" ]; then set -- --platform "$platform"; fi
cd -- "$root"
exec docker --context "$context" compose -f compose.yaml run --rm convert-file "$@"
