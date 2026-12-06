[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)] [string] $Workbook,
    [Alias('OutputDir')] [string] $OutDir,
    [ValidateSet('camunda7', 'camunda8')] [string] $Platform
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

function Assert-LocalDirectory([System.IO.DirectoryInfo] $Directory) {
    $full = $Directory.FullName
    if ($full -notmatch '^[A-Za-z]:\\' -or $full.Substring(2).Contains(':') -or $full -match '[\r\n]') {
        throw 'Use an ordinary path on a local fixed drive.'
    }
    $drive = [System.IO.DriveInfo]::new($Directory.Root.FullName)
    if ($drive.DriveType -ne [System.IO.DriveType]::Fixed) { throw 'Use a local fixed drive.' }
    for ($dir = $Directory; $dir -and $dir.Exists; $dir = $dir.Parent) {
        if ($dir.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
            throw 'Paths inside a junction or another reparse point are unsupported.'
        }
    }
}

$status = 1
$previousInput = $env:EXCEL2DMN_INPUT_FILE
$previousOutput = $env:EXCEL2DMN_OUTPUT_DIR
$locationPushed = $false
try {
    if ($env:OS -ne 'Windows_NT') { throw 'On Linux or macOS use excel2dmn-sandbox.sh.' }
    $file = Get-Item -LiteralPath $Workbook -Force
    if ($file -isnot [System.IO.FileInfo] -or $file.Extension -ine '.xlsx' -or
        ($file.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -or
        $file.Name -match '[:\r\n]') { throw 'Input must be a local .xlsx file, not a symlink.' }
    Assert-LocalDirectory $file.Directory

    if (-not $OutDir) { $OutDir = Join-Path $file.DirectoryName ($file.BaseName + '.dmn') }
    $output = [System.IO.DirectoryInfo]::new(
        $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir))
    if (-not $output.Exists -and (-not $output.Parent -or -not $output.Parent.Exists)) {
        throw 'The output folder parent must exist.'
    }
    if ($output.Exists) { Assert-LocalDirectory $output }
    else { Assert-LocalDirectory $output.Parent }
    $dest = $output.FullName.TrimEnd([char]'\')
    $prefix = $dest + '\'
    if ($dest.Length -le 2 -or $file.FullName.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        $PSScriptRoot.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        $PSScriptRoot.Equals($dest, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Use a dedicated output folder that does not contain the workbook or the Sandbox kit.'
    }
    if ($dest.Substring(2).Contains(':') -or $dest -match '[\r\n]') { throw 'Invalid output path.' }

    if ($env:DOCKER_HOST) { throw 'Unset DOCKER_HOST and select local Docker Desktop.' }
    $docker = (Get-Command docker.exe -CommandType Application | Select-Object -First 1).Source
    $context = & $docker context show
    if ($LASTEXITCODE -ne 0 -or $context -isnot [string] -or $context -notmatch '\A[a-zA-Z0-9][a-zA-Z0-9_.-]*\z') {
        throw 'Could not identify the local Docker context.'
    }
    $socket = & $docker context inspect --format '{{.Endpoints.docker.Host}}' -- $context
    if ($LASTEXITCODE -ne 0 -or $socket -isnot [string] -or
        $socket -inotmatch '\Anpipe:////\./pipe/(?:dockerDesktopLinuxEngine|docker_engine)\z') {
        throw 'Select the local Docker Desktop Linux engine; remote contexts are unsupported.'
    }
    $engine = & $docker --context $context info --format '{{.OSType}} {{json .SecurityOptions}}'
    if ($LASTEXITCODE -ne 0 -or $engine -isnot [string] -or $engine -notmatch '\Alinux ' -or $engine -match 'name=(rootless|userns)') {
        throw 'Start Docker Desktop in Linux container mode with standard ID mapping.'
    }

    $null = [System.IO.Directory]::CreateDirectory($dest)
    $env:EXCEL2DMN_INPUT_FILE = $file.FullName
    $env:EXCEL2DMN_OUTPUT_DIR = $dest
    Push-Location -LiteralPath $PSScriptRoot
    $locationPushed = $true
    $dockerArgs = @('--context', $context, 'compose', '-f', 'compose.yaml', 'run', '--rm', 'convert')
    if ($Platform) { $dockerArgs += @('--platform', $Platform.ToLowerInvariant()) }
    Write-Output "Output base: $dest"
    & $docker @dockerArgs
    $status = $LASTEXITCODE
}
catch {
    [Console]::Error.WriteLine("error: $($_.Exception.Message)")
}
finally {
    if ($locationPushed) { Pop-Location }
    $env:EXCEL2DMN_INPUT_FILE = $previousInput
    $env:EXCEL2DMN_OUTPUT_DIR = $previousOutput
}
exit $status
