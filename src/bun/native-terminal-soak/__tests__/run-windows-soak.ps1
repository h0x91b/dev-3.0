param(
    [string]$Bun = "bun",
    [int]$Sessions = 4,
    [int]$Reconnects = 24,
    [int]$CreateStop = 6,
    [string]$Out = "$env:TEMP\dev3-native-soak-summary.json"
)

$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT") {
    throw "The native-session soak gate must run on native Windows."
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..\..")).Path
Push-Location $repoRoot
try {
    $version = (& $Bun --version).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw "Could not run Bun from '$Bun'."
    }
    $expected = (Select-String -LiteralPath (Join-Path $repoRoot "src\shared\native-terminal-runtime.ts") -Pattern 'PACKAGED_BUN_VERSION = "([^"]+)"').Matches[0].Groups[1].Value
    if ($version -ne $expected) {
        throw "Expected Bun $expected, found $version."
    }

    & $Bun "src/bun/native-terminal-soak/run-soak.ts" `
        "--sessions" $Sessions "--reconnects" $Reconnects "--create-stop" $CreateStop "--out" $Out
    if ($LASTEXITCODE -ne 0) {
        throw "Native terminal soak FAILED. Machine-readable reasons: $Out"
    }
    Write-Host "Native terminal soak PASSED. Summary: $Out"
} finally {
    Pop-Location
}
