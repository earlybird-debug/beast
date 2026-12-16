param(
  [switch]$NoBundle
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$dir = Join-Path $env:LOCALAPPDATA 'beast-updater'
$encrypted = Join-Path $dir 'beast.key.dpapi'
if (-not (Test-Path -LiteralPath $encrypted)) { throw "Encrypted signing key not found at $encrypted. Run the updater setup steps in docs/UPDATER.md first." }
$tempKey = Join-Path ([System.IO.Path]::GetTempPath()) ("beast-signing-" + [System.Guid]::NewGuid().ToString('N') + ".key")
try {
  $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect([System.IO.File]::ReadAllBytes($encrypted), $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [System.IO.File]::WriteAllBytes($tempKey, $bytes)
  $env:TAURI_SIGNING_PRIVATE_KEY = $tempKey
  $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
  Push-Location (Join-Path $PSScriptRoot '..')
  try {
    if ($NoBundle) {
      & npm --prefix desktop run build:exe
    } else {
      & npm --prefix desktop run build
    }
    if ($LASTEXITCODE -ne 0) { throw "Desktop build failed with exit code $LASTEXITCODE." }
  } finally {
    Pop-Location
  }
} finally {
  if (Test-Path -LiteralPath $tempKey) { Remove-Item -LiteralPath $tempKey -Force }
  Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
}
