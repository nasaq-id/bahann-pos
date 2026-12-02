# Points the receipt printer queue at the USB port Windows gave the XS80 (USB 0418:5011).
# Windows makes a USBnnn port the first time the printer is plugged in; until then the queue prints to NUL:.
# Safe to run any time: it only changes the queue's port. Run by the "LakuPOS sambung printer" task at logon and at
# start-up (see printer-pos80.ps1), or by hand.
param([string]$PrinterName = 'POS80 Kasir', [string]$VidPid = 'VID_0418&PID_5011')

$log = 'C:\LakuPOS\printer-pos80.log'
function Log($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  sambung: $m" | Tee-Object -FilePath $log -Append }

$printer = Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue
if (-not $printer) { Log "antrean '$PrinterName' tidak ada; jalankan printer-pos80.ps1 dulu"; exit 1 }

# USB printers Windows has seen, with the port it gave each one.
$classKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\DeviceClasses\{28d78fad-5a12-11d1-ae5b-0000f803a8c2}'
$ports = @()
foreach ($dev in Get-ChildItem $classKey -ErrorAction SilentlyContinue) {
  $params = Join-Path $dev.PSPath '#\Device Parameters'
  $port = (Get-ItemProperty $params -ErrorAction SilentlyContinue).'Port Name'
  if ($port) { $ports += [pscustomobject]@{ Device = $dev.PSChildName; Port = $port } }
}
$match = $ports | Where-Object { $_.Device -match [regex]::Escape($VidPid) } | Select-Object -Last 1
if (-not $match -and $ports.Count -eq 1) { $match = $ports[0] }  # the only USB printer this PC has seen

if (-not $match) { Log "printer USB belum terlihat (port sekarang $($printer.PortName))"; exit 0 }
if ($printer.PortName -eq $match.Port) { Log "sudah di $($match.Port)"; exit 0 }
Set-Printer -Name $PrinterName -PortName $match.Port
Log "port $($printer.PortName) -> $($match.Port) ($($match.Device))"
