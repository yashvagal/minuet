param(
    [Parameter(Mandatory=$true)]
    [string]$FilePath
)

# Signs Windows files with Azure Artifact Signing (formerly Trusted Signing) for StudiUp LLC once its account
# exists. Until the AZURE_* secrets are added to the repo this does nothing, so builds stay unsigned.
# Needs trusted-signing-cli on PATH (the workflow installs it only when the secrets exist).
if (-not $env:AZURE_CODESIGN_ENDPOINT -or -not $env:AZURE_CLIENT_ID) {
    Write-Host "Not signing $FilePath (no Azure Artifact Signing account configured)"
    exit 0
}

Write-Host "Signing: $FilePath"
trusted-signing-cli -e $env:AZURE_CODESIGN_ENDPOINT -a $env:AZURE_CODESIGN_ACCOUNT -c $env:AZURE_CODESIGN_PROFILE -d "Minuet" $FilePath
if ($LASTEXITCODE -ne 0) {
    Write-Error "Signing failed with exit code $LASTEXITCODE"
    exit $LASTEXITCODE
}

$sig = Get-AuthenticodeSignature -FilePath $FilePath
if ($sig.Status -ne 'Valid') {
    Write-Error "Signature check failed after signing: $($sig.Status) $($sig.StatusMessage)"
    exit 1
}
Write-Host "Signed: $FilePath"
