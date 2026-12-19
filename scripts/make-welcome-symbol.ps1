param(
  [Parameter(Mandatory = $true)]
  [string]$Source,
  [string]$Output = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$sourcePath = (Resolve-Path -LiteralPath $Source).Path
if (-not $Output) {
  $Output = Join-Path (Join-Path $PSScriptRoot '..') 'public\welcome-symbol.png'
}
$outputPath = [System.IO.Path]::GetFullPath($Output)
$bitmap = [System.Drawing.Bitmap]::FromFile($sourcePath)
try {
  $width = $bitmap.Width
  $height = $bitmap.Height
  $result = New-Object System.Drawing.Bitmap($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try {
    for ($y = 0; $y -lt $height; $y++) {
      for ($x = 0; $x -lt $width; $x++) {
        $pixel = $bitmap.GetPixel($x, $y)
        $luminance = 0.299 * $pixel.R + 0.587 * $pixel.G + 0.114 * $pixel.B
        # Treat paper white as fully transparent; keep the antialiased ink edge.
        $alpha = [Math]::Max(0, [Math]::Min(255, [Math]::Round((238 - $luminance) * 255 / (238 - 18))))
        $result.SetPixel($x, $y, [System.Drawing.Color]::FromArgb([int]$alpha, 255, 255, 255))
      }
    }
    $outputDir = Split-Path -Parent $outputPath
    if (-not (Test-Path -LiteralPath $outputDir)) { New-Item -ItemType Directory -Path $outputDir -Force | Out-Null }
    $result.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $result.Dispose()
  }
} finally {
  $bitmap.Dispose()
}
Write-Output "Wrote transparent symbol mask to $outputPath ($width x $height). The source file was not changed."
