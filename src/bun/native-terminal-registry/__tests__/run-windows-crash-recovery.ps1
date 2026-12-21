param(
    [string]$Bun = "bun"
)

$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT") {
    throw "This verification must run on native Windows."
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

    & $Bun "src/bun/native-terminal-registry/__tests__/crash-recovery.bun-e2e.ts"
    if ($LASTEXITCODE -ne 0) {
        throw "Native-session host crash recovery proof failed."
    }
} finally {
    Pop-Location
}
