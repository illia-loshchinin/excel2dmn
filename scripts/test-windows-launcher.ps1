# Contract test of the actual Windows launcher. The Docker executable is a stub;
# this checks PowerShell/native argument handling, not Docker Desktop virtualization.
$ErrorActionPreference = 'Stop'
$root = Join-Path ([System.IO.Path]::GetTempPath()) ('Excel2DMN contract ' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $root
$oldPath = $env:PATH
try {
    $docker = Join-Path $root 'docker.exe'
    Add-Type -Language CSharp -OutputAssembly $docker -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.IO;
using System.Linq;
public static class DockerStub {
    public static int Main(string[] args) {
        var mode = Environment.GetEnvironmentVariable("EXCEL2DMN_TEST_DOCKER_MODE");
        if (args.Length < 2) return 98;
        if (args[0] == "context" && args[1] == "show") {
            Console.WriteLine("desktop-linux"); return 0;
        }
        if (args[0] == "context" && args[1] == "inspect") {
            Console.WriteLine(mode == "remote" ? "tcp://docker.example:2376" : "npipe:////./pipe/dockerDesktopLinuxEngine");
            return 0;
        }
        if (!args.Take(2).SequenceEqual(new [] { "--context", "desktop-linux" })) return 98;
        if (args[2] == "info") {
            Console.WriteLine("linux [\"name=seccomp\"]"); return 0;
        }
        if (args[2] == "image" && args[3] == "inspect") {
            if (mode == "missing") return 1;
            Console.WriteLine("sha256:" + new String('a',64)); return 0;
        }
        if (args[2] == "compose") {
            File.WriteAllLines(Environment.GetEnvironmentVariable("EXCEL2DMN_TEST_DOCKER_ARGV"),
                args.Concat(new [] {
                    Environment.GetEnvironmentVariable("EXCEL2DMN_INPUT_FILE"),
                    Environment.GetEnvironmentVariable("EXCEL2DMN_OUTPUT_DIR")
                }));
            return mode == "fail" ? 9 : 0;
        }
        if (args[2] == "run") {
            File.WriteAllLines(Environment.GetEnvironmentVariable("EXCEL2DMN_TEST_DOCKER_ARGV"), args);
            return mode == "fail" ? 9 : 0;
        }
        return 99;
    }
}
'@
    $env:PATH = "$root;$oldPath"
    $env:EXCEL2DMN_TEST_DOCKER_ARGV = Join-Path $root 'docker-args.txt'
    $launcher = Join-Path $PSScriptRoot 'docker-convert.ps1'
    $workbook = Join-Path $root 'shipping rules.xlsx'
    Set-Content -LiteralPath $workbook -Value 'synthetic input for argument test'
    $imageId = 'sha256:' + ('a' * 64)
    $registryImage = 'registry.example/team/excel2dmn@sha256:' + ('b' * 64)
    $before = (Get-FileHash -LiteralPath $workbook -Algorithm SHA256).Hash

    $env:EXCEL2DMN_TEST_DOCKER_MODE = 'ok'
    $output = @(& $launcher $workbook camunda8 -Image $registryImage)
    if ($LASTEXITCODE -ne 0 -or $output.Count -ne 1 -or $output[0] -notlike 'Output directory: *') {
        throw 'Expected success and one output path.'
    }
    $dest = $output[0].Substring('Output directory: '.Length)
    $argv = @(Get-Content -LiteralPath $env:EXCEL2DMN_TEST_DOCKER_ARGV)
    $expected = @(
        '--context', 'desktop-linux', 'run', '--rm', '--pull=never', '--init',
        '--user', '1000:1000', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
        '--security-opt=no-new-privileges=true', '--memory', '768m', '--pids-limit', '64',
        '--cpus', '1.0', '--env', 'NODE_OPTIONS=--max-old-space-size=512',
        '--mount', "type=bind,src=$workbook,dst=/input/workbook.xlsx,readonly",
        '--mount', "type=bind,src=$dest,dst=/output",
        $imageId, 'convert', '/input/workbook.xlsx', '--out-dir', '/output', '--platform', 'camunda8'
    )
    if ($argv.Count -ne $expected.Count -or ($argv -join "`n") -cne ($expected -join "`n")) {
        throw 'Unexpected Docker arguments.'
    }
    if ((Get-FileHash -LiteralPath $workbook -Algorithm SHA256).Hash -cne $before) { throw 'Input changed.' }

    foreach ($case in @('remote', 'missing', 'tag', 'comma')) {
        Remove-Item -LiteralPath $env:EXCEL2DMN_TEST_DOCKER_ARGV -ErrorAction SilentlyContinue
        $env:EXCEL2DMN_TEST_DOCKER_MODE = $case
        $chosenImage = if ($case -eq 'tag') { 'registry.example/team/excel2dmn:latest' } else { $imageId }
        $candidate = if ($case -eq 'comma') {
            $withComma = Join-Path $root 'shipping,rules.xlsx'
            Copy-Item -LiteralPath $workbook -Destination $withComma
            $withComma
        } else { $workbook }
        $null = & $launcher $candidate -Image $chosenImage
        if ($LASTEXITCODE -eq 0 -or (Test-Path -LiteralPath $env:EXCEL2DMN_TEST_DOCKER_ARGV)) {
            throw "Rejected case $case reached docker run."
        }
    }

    $env:EXCEL2DMN_TEST_DOCKER_MODE = 'fail'
    $null = & $launcher $workbook -Image $imageId
    if ($LASTEXITCODE -ne 9) { throw 'Container error code was lost.' }
    if (@(Get-ChildItem -LiteralPath $root -Directory).Count -ne 2) {
        throw 'Expected two distinct output directories and no output for rejected inputs.'
    }
    $composeLauncher = Join-Path (Split-Path -Parent $PSScriptRoot) 'excel2dmn-sandbox.ps1'
    $env:EXCEL2DMN_TEST_DOCKER_MODE = 'ok'
    $env:EXCEL2DMN_INPUT_FILE = 'caller-input'
    $env:EXCEL2DMN_OUTPUT_DIR = 'caller-output'
    $null = & $composeLauncher $workbook
    if ($LASTEXITCODE -ne 0) { throw 'Compose launcher default path failed.' }
    $argv = @(Get-Content -LiteralPath $env:EXCEL2DMN_TEST_DOCKER_ARGV)
    $prefix = @('--context', 'desktop-linux', 'compose', '-f', 'compose.yaml', 'run', '--rm', 'convert')
    $defaultOut = Join-Path $root 'shipping rules.dmn'
    if (($argv -join '|') -cne (($prefix + @($workbook, $defaultOut)) -join '|')) {
        throw 'Workbook or default output was not forwarded through Compose.'
    }
    $chosenOut = Join-Path $root 'custom output'
    $null = & $composeLauncher $workbook -OutDir $chosenOut -Platform camunda8
    if ($LASTEXITCODE -ne 0) { throw 'Compose launcher explicit path failed.' }
    $argv = @(Get-Content -LiteralPath $env:EXCEL2DMN_TEST_DOCKER_ARGV)
    if (($argv -join '|') -cne (($prefix + @('--platform', 'camunda8', $workbook, $chosenOut)) -join '|')) {
        throw 'Explicit output or platform was not forwarded through Compose.'
    }
    if ($env:EXCEL2DMN_INPUT_FILE -ne 'caller-input' -or $env:EXCEL2DMN_OUTPUT_DIR -ne 'caller-output') {
        throw 'Compose launcher modified the caller environment.'
    }
    Remove-Item -LiteralPath $env:EXCEL2DMN_TEST_DOCKER_ARGV
    $null = & $composeLauncher $workbook -OutDir $root
    if ($LASTEXITCODE -eq 0 -or (Test-Path -LiteralPath $env:EXCEL2DMN_TEST_DOCKER_ARGV)) {
        throw 'Compose launcher accepted an output folder containing the input.'
    }
    Write-Output 'Windows launcher and Compose argument contracts passed (Docker stub).'
    exit 0
}
finally {
    $env:PATH = $oldPath
    Remove-Item Env:EXCEL2DMN_TEST_DOCKER_ARGV,Env:EXCEL2DMN_TEST_DOCKER_MODE,Env:EXCEL2DMN_INPUT_FILE,Env:EXCEL2DMN_OUTPUT_DIR -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $root -Recurse -Force
}
