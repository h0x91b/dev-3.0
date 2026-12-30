# Finds or stops every running dev3 of one channel: the installed one, and one started from an unpacked zip,
# because two of them would work on the same ~/.dev3.0. Shipped with the installer and kept for the uninstaller.
# check: exit 10 when one runs. stop: exit 0 once none is left, 1 when one will not end.
param(
	[Parameter(Mandatory)][string]$App,
	[Parameter(Mandatory)][string]$Identifier,
	[Parameter(Mandatory)][string]$Channel,
	[Parameter(Mandatory)][ValidateSet('check', 'stop')][string]$Mode
)
$ErrorActionPreference = 'SilentlyContinue'

function Find-Dev3 {
	foreach ($process in Get-Process) {
		$path = $process.Path
		if (-not $path) { continue }
		if ($path.StartsWith("$App\", [StringComparison]::OrdinalIgnoreCase)) { $process; continue }
		if ($process.Name -notin 'launcher', 'bun') { continue }
		$versionFile = Join-Path (Split-Path (Split-Path $path)) 'Resources\version.json'
		if (-not (Test-Path -LiteralPath $versionFile)) { continue }
		$bundle = Get-Content -Raw -LiteralPath $versionFile | ConvertFrom-Json
		if ($bundle.identifier -eq $Identifier -and $bundle.channel -eq $Channel) { $process }
	}
}

if ($Mode -eq 'check') {
	if (@(Find-Dev3).Count -gt 0) { exit 10 }
	exit 0
}
foreach ($attempt in 1..40) {
	$running = @(Find-Dev3)
	if ($running.Count -eq 0) { exit 0 }
	$running | Stop-Process -Force
	Start-Sleep -Milliseconds 500
}
exit 1
