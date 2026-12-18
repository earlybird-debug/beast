param(
  [Parameter(Mandatory = $true)]
  [string]$PortableDir,
  [switch]$Remove
)
# Optional Start Menu shortcut for the portable build.
# Add:    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\portable-shortcut.ps1 -PortableDir "C:\path\to\portable"
# Remove: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\portable-shortcut.ps1 -PortableDir "C:\path\to\portable" -Remove
$ErrorActionPreference = 'Stop'
$dir = (Resolve-Path -LiteralPath $PortableDir).Path
$exe = Join-Path $dir 'beast-desktop.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
  throw "beast-desktop.exe was not found in $dir."
}
$shortcutPath = Join-Path (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs') 'Beast.lnk'
$shell = New-Object -ComObject WScript.Shell

if ($Remove) {
  if (-not (Test-Path -LiteralPath $shortcutPath)) {
    Write-Output 'No Beast Start Menu shortcut was found.'
    exit 0
  }
  $existing = $shell.CreateShortcut($shortcutPath)
  if ($existing.TargetPath -and ($existing.TargetPath -ine $exe)) {
    throw "The Beast Start Menu shortcut points to $($existing.TargetPath), so it was not removed."
  }
  Remove-Item -LiteralPath $shortcutPath -Force
  Write-Output "Removed $shortcutPath"
  exit 0
}

if (Test-Path -LiteralPath $shortcutPath) {
  $existing = $shell.CreateShortcut($shortcutPath)
  if ($existing.TargetPath -and ($existing.TargetPath -ine $exe)) {
    throw "A Beast Start Menu shortcut already exists for $($existing.TargetPath). Remove it first or keep using that copy."
  }
}
$link = $shell.CreateShortcut($shortcutPath)
$link.TargetPath = $exe
$link.WorkingDirectory = $dir
$link.IconLocation = "$exe,0"
$link.Description = 'Beast portable'
$link.Save()
Write-Output "Added $shortcutPath -> $exe"
