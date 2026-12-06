# Run manually on the Windows target with an approved Linux image preinstalled.
[CmdletBinding()]
param([Parameter(Mandatory = $true)] [string] $Image)
$ErrorActionPreference = 'Stop'
if ($Image -cnotmatch '\A(?:[a-z0-9][a-z0-9._:/-]*@)?sha256:[a-f0-9]{64}\z') {
    throw 'Pass the approved image ID or repository digest.'
}
$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $PSScriptRoot 'docker-convert.ps1'
$fixture = Join-Path $root 'test\fixtures\shipping_rates_DMN.xlsx'
$work = Join-Path ([System.IO.Path]::GetTempPath()) ('Excel2DMN smoke ' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
try {
    $book = Join-Path $work 'shipping rates.xlsx'
    Copy-Item -LiteralPath $fixture -Destination $book
    $before = (Get-FileHash -LiteralPath $book -Algorithm SHA256).Hash
    foreach ($platform in @('camunda7', 'camunda8')) {
        $lines = @(& $launcher $book $platform -Image $Image)
        if ($LASTEXITCODE -ne 0) { throw "Launcher failed for $platform." }
        $output = @($lines | Where-Object { $_ -like 'Output directory: *' })
        if ($output.Count -ne 1) { throw 'Launcher did not print exactly one output path.' }
        $dir = $output[0].Substring('Output directory: '.Length)
        if (-not $dir.StartsWith($work + [System.IO.Path]::DirectorySeparatorChar)) {
            throw 'Unexpected output path.'
        }
        $files = @(Get-ChildItem -LiteralPath $dir -File)
        if ($files.Count -ne 1 -or $files[0].Name -cne 'SHIPPING_RATES.dmn') { throw 'Unexpected DMN output.' }
        $doc = [System.Xml.XmlDocument]::new()
        $doc.XmlResolver = $null
        $doc.Load($files[0].FullName)
        if ($null -eq $doc.SelectSingleNode('//*[local-name()="decision" and @id="SHIPPING_RATES"]/*[local-name()="decisionTable"]')) {
            throw 'Expected shipping-rates decision table is missing.'
        }
        $camunda8 = $doc.DocumentElement.GetAttribute('executionPlatform', 'http://camunda.org/schema/modeler/1.0')
        if (($platform -eq 'camunda8') -ne ($camunda8 -eq 'Camunda Cloud')) { throw 'Wrong Camunda mode.' }
    }
    if ((Get-FileHash -LiteralPath $book -Algorithm SHA256).Hash -cne $before) { throw 'Input workbook changed.' }
    if (@(Get-ChildItem -LiteralPath $work -Directory).Count -ne 2) { throw 'Expected two distinct output directories.' }
    Write-Output 'Windows Docker Desktop smoke passed.'
}
finally {
    Remove-Item -LiteralPath $work -Recurse -Force
}
