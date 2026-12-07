$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

try {
    $root = Split-Path -Parent $PSScriptRoot
    Set-Location -LiteralPath $root

    $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $npm = (Get-Command npm.cmd -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    Get-Command cargo.exe -CommandType Application -ErrorAction Stop | Out-Null

    $versionText = & $node --version
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $nodeVersion = [version] (($versionText | Out-String).Trim().TrimStart('v'))
    if ($nodeVersion -lt [version] '22.12.0') {
        throw 'Node.js 22.12.0 or newer is required. Update Node.js and restart MeGit so it receives the updated PATH.'
    }

    $manifest = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $env:CARGO_TARGET_DIR = Join-Path $root 'desktop/src-tauri/target'
    $output = Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release/bundle/nsis'
    $installer = Join-Path $output "MeGit_$($manifest.version)_x64-setup.exe"
    $builder = Join-Path $root 'desktop/build.ps1'
    $powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'

    Write-Output "Preparing MeGit $($manifest.version) desktop build dependencies..."
    & $npm ci --include=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Output 'Building the Windows x64 NSIS installer...'
    & $powershell -NoProfile -NonInteractive -File $builder
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) {
        throw "Expected installer was not generated: $installer"
    }
    Write-Output "Build output: $output"
    Write-Output "Installer: $installer"
    Write-Output "SHA-256: $((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant())"
    exit 0
} catch {
    [Console]::Error.WriteLine(('MeGit desktop build failed: ' + $_.Exception.Message))
    exit 1
}
