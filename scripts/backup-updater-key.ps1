param(
  [Parameter(Mandatory = $true)]
  [string]$Destination
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$dir = Join-Path $env:LOCALAPPDATA 'beast-updater'
$encrypted = Join-Path $dir 'beast.key.dpapi'
$public = Join-Path $dir 'beast.key.pub'
if (-not (Test-Path -LiteralPath $encrypted)) { throw "Encrypted signing key not found at $encrypted" }
if (-not (Test-Path -LiteralPath $public)) { throw "Public key not found at $public" }
New-Item -ItemType Directory -Path $Destination -Force | Out-Null
$bytes = [System.Security.Cryptography.ProtectedData]::Unprotect([System.IO.File]::ReadAllBytes($encrypted), $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
$keyOut = Join-Path $Destination 'beast-updater.key'
[System.IO.File]::WriteAllBytes($keyOut, $bytes)
Copy-Item -LiteralPath $public -Destination (Join-Path $Destination 'beast-updater.key.pub') -Force
Write-Output "Backed up the signing key to $Destination."
Write-Output 'Store this folder offline (for example on an encrypted USB drive or in a password manager attachment).'
Write-Output 'Anyone with this private key can sign updates for existing beast installations. Never commit or share it.'
