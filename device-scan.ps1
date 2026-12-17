# Read-only list of connected peripherals for beast's Devices & Peripherals page.
# It never changes settings, never includes serial numbers or full device paths,
# and returns only name, maker, class, connection type, and vendor/product IDs.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$allowedClasses = @('Keyboard', 'Mouse', 'HIDClass', 'USB', 'Bluetooth', 'Battery', 'Image')
$skipNamePatterns = @(
  'hub', 'host controller', 'composite device', 'bluetooth adapter', 'bluetooth radio',
  'enumerator', 'virtual', 'root ', 'usb root', 'system controller', 'consumer control',
  'vendor-defined', 'input configuration', 'programmable button', 'wireless controller'
)
$receiverProducts = @(
  'c52b', 'c532', 'c539', 'c53a', 'c53d', 'c53f', 'c541', 'c545', 'c547', 'c548',
  'c517', 'c518', 'c51a', 'c51b', 'c521', 'c525', 'c526', 'c52e', 'c52f', 'c531', 'c534', 'c537'
)

function Get-WirelessProductId {
  param([string]$id)
  if ($id -match 'PID_&?([0-9A-Fa-f]{4})') { return $Matches[1].ToLowerInvariant() }
  return ''
}

$seen = @{}
$out = @()

$devices = Get-PnpDevice -PresentOnly | Where-Object {
  $_.FriendlyName -and ($allowedClasses -contains $_.Class) -and $_.Status -ne 'Unknown'
}

foreach ($device in $devices) {
  $name = [string]$device.FriendlyName
  $lower = $name.ToLowerInvariant()
  $skip = $false
  foreach ($pattern in $skipNamePatterns) {
    if ($lower -like "*$pattern*") { $skip = $true; break }
  }
  if ($skip) { continue }

  $instanceId = [string]$device.InstanceId
  $vidHex = ''
  $pidHex = ''
  if ($instanceId -match 'VID_(&?[0-9A-Fa-f]{4})') {
    $vidHex = $Matches[1].TrimStart('&').ToLowerInvariant()
  }
  if ($instanceId -match 'PID_(&?[0-9A-Fa-f]{4})') {
    $pidHex = $Matches[1].TrimStart('&').ToLowerInvariant()
  }

  $connection = 'Unknown'
  $service = [string]$device.Service
  if ($instanceId -match '^BTHENUM|^BTHLE|^HID\\\{.*_Dev_' -or $service -match 'Bth') {
    $connection = 'Bluetooth'
  } elseif ($instanceId -match '^USB\\|^HID\\VID_' -or $vidHex -and $pidHex) {
    $connection = 'USB'
  }
  if ($connection -eq 'USB' -and ($receiverProducts -contains $pidHex -or $lower -match 'receiver|unifying|bolt|lightspeed|dongle')) {
    $connection = 'USB wireless receiver'
  }

  $manufacturer = [string]$device.Manufacturer
  if (-not $manufacturer -or $manufacturer -match '^Microsoft$' -and $lower -match '^HID-compliant') {
    $manufacturer = if ($manufacturer) { $manufacturer } else { '' }
  }

  $key = ("{0}|{1}|{2}|{3}" -f $name.ToLowerInvariant(), $vidHex, $pidHex, $connection)
  if ($seen.ContainsKey($key)) { continue }
  $seen[$key] = $true

  $out += [ordered]@{
    name = $name
    manufacturer = $manufacturer
    deviceClass = [string]$device.Class
    connection = $connection
    vendorId = [string]$vidHex
    productId = [string]$pidHex
    status = [string]$device.Status
  }
  if ($out.Count -ge 80) { break }
}

ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
