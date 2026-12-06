# PowerShell 5.1+ on Windows with Docker Desktop set to Linux containers.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)] [string] $Workbook,
    [Parameter(Position = 1)] [ValidateSet('camunda7', 'camunda8')] [string] $Platform = 'camunda7',
    [string] $Image = $env:EXCEL2DMN_SANDBOX_IMAGE
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

try {
    if ($env:OS -ne 'Windows_NT') { throw 'On Linux or macOS use docker-convert.sh.' }
    if ($env:DOCKER_HOST) { throw 'Unset DOCKER_HOST and select local Docker Desktop.' }
    $docker = (Get-Command docker.exe -CommandType Application | Select-Object -First 1).Source

    $inputFile = Get-Item -LiteralPath $Workbook -Force
    if ($inputFile -isnot [System.IO.FileInfo] -or $inputFile.Extension -ine '.xlsx') {
        throw 'Input must be an existing .xlsx file.'
    }
    $fullPath = $inputFile.FullName
    if ($fullPath -notmatch '^[A-Za-z]:\\' -or $fullPath.Substring(2).Contains(':') -or
        $fullPath -match '[,"\r\n\[\]]') {
        throw 'Use an ordinary local drive path with no commas, double quotes, square brackets, alternate data streams, or line breaks.'
    }
    $drive = [System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($fullPath))
    if ($drive.DriveType -ne [System.IO.DriveType]::Fixed) { throw 'Use a local fixed drive.' }
    if ($inputFile.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
        throw 'The input must not be a symlink or another reparse point.'
    }
    for ($dir = $inputFile.Directory; $null -ne $dir; $dir = $dir.Parent) {
        if ($dir.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
            throw 'The workbook must not be inside a junction or another reparse point.'
        }
    }

    $context = & $docker context show
    if ($LASTEXITCODE -ne 0 -or $context -isnot [string] -or $context -notmatch '\A[a-zA-Z0-9][a-zA-Z0-9_.-]*\z') {
        throw 'Could not identify the local Docker context.'
    }
    $socket = & $docker context inspect --format '{{.Endpoints.docker.Host}}' -- $context
    if ($LASTEXITCODE -ne 0 -or
        $socket -isnot [string] -or $socket -inotmatch '\Anpipe:////\./pipe/(?:dockerDesktopLinuxEngine|docker_engine)\z') {
        throw 'Select the local Docker Desktop Linux engine; remote contexts are unsupported.'
    }
    $engine = & $docker --context $context info --format '{{.OSType}} {{json .SecurityOptions}}'
    if ($LASTEXITCODE -ne 0 -or $engine -isnot [string] -or $engine -notmatch '\Alinux ' -or $engine -match 'name=(rootless|userns)') {
        throw 'Start Docker Desktop in Linux container mode with standard ID mapping.'
    }

    if (-not $Image) { $Image = 'excel2dmn:local' }
    elseif ($Image -cnotmatch '\A(?:[a-z0-9][a-z0-9._:/-]*@)?sha256:[a-f0-9]{64}\z') {
        throw 'Use an immutable Docker image ID or repository digest.'
    }
    $imageId = & $docker --context $context image inspect --format '{{.Id}}' -- $Image
    if ($LASTEXITCODE -ne 0 -or $imageId -isnot [string] -or $imageId -cnotmatch '\Asha256:[0-9a-f]{64}\z') {
        throw 'Image not available locally. Install the approved image first.'
    }

    $suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $name = $inputFile.BaseName + '.dmn.' + $suffix
    $output = Join-Path -Path $inputFile.DirectoryName -ChildPath $name
    # New-Item without -Force fails if the directory already exists.
    $null = New-Item -ItemType Directory -Path $inputFile.DirectoryName -Name $name
    $dockerArgs = @(
        '--context', $context, 'run', '--rm', '--pull=never', '--init',
        '--user', '1000:1000', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
        '--security-opt=no-new-privileges=true', '--memory', '768m', '--pids-limit', '64',
        '--cpus', '1.0', '--env', 'NODE_OPTIONS=--max-old-space-size=512',
        '--mount', "type=bind,src=$fullPath,dst=/input/workbook.xlsx,readonly",
        '--mount', "type=bind,src=$output,dst=/output",
        $imageId, 'convert', '/input/workbook.xlsx', '--out-dir', '/output', '--platform',
        $Platform.ToLowerInvariant()
    )
    Write-Output "Output directory: $output"
    & $docker @dockerArgs
    $status = $LASTEXITCODE
    if ($status -ne 0) {
        [Console]::Error.WriteLine('Conversion failed; the fresh output directory may contain partial results.')
    }
    exit $status
}
catch {
    [Console]::Error.WriteLine("error: $($_.Exception.Message)")
    exit 1
}
