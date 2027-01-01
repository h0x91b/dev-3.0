# Exit code 20 only when the file carries a valid Authenticode signature of Microsoft.
# Any other end, a PowerShell error included, means: do not run the file.
param([Parameter(Mandatory = $true)][string]$Path)

$ErrorActionPreference = 'Stop'
try {
	# Setup can inherit PowerShell 7's module path, where Windows PowerShell cannot load this cmdlet.
	$env:PSModulePath = Join-Path $PSHOME 'Modules'
	$signature = Get-AuthenticodeSignature -LiteralPath $Path
	$signer = $signature.SignerCertificate
	if ($signature.Status -eq 'Valid' -and
		$signer.GetNameInfo('SimpleName', $false) -ceq 'Microsoft Corporation' -and
		$signer.Subject -cmatch '(^|, )O=Microsoft Corporation(,|$)') { exit 20 }
} catch { }
exit 1
