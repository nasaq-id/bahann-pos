# Installs the Iware XS80 receipt printer driver (model POS80) without the vendor's setup window, the way its
# DriverSetup does it (AddPrinterDriver, no INF): cpplotdrv.dll / cpplotdui.dll with the POS80.ini profile.
# Then makes the queue "POS80 Kasir" (on NUL: until the printer is plugged in), the default printer of the user
# running this, and a task that moves the queue to the printer's USB port at every logon and start-up.
# Run as administrator from the folder holding drivers\POS80 (extracted from POS80Setup_20220415.exe:
# DriverFiles\Driver\64\cpplotdrv.dll, cpplotdui.dll and DriverFiles\ModelConfigs\POS80.ini). Running it again is safe.
param([string]$PrinterName = 'POS80 Kasir', [string]$DriverName = 'POS80')

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $here 'drivers\POS80'
$log = 'C:\LakuPOS\printer-pos80.log'
New-Item -ItemType Directory -Force -Path 'C:\LakuPOS' | Out-Null
function Log($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  pasang: $m" | Tee-Object -FilePath $log -Append }

# 1. The driver.
if (Get-PrinterDriver -Name $DriverName -ErrorAction SilentlyContinue) {
  Log "driver $DriverName sudah ada"
} else {
  foreach ($f in 'cpplotdrv.dll', 'cpplotdui.dll', 'POS80.ini') {
    if (-not (Test-Path (Join-Path $src $f))) { throw "Berkas $f tidak ada di $src" }
  }
  Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class LakuSpool {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DRIVER_INFO_3 {
    public uint cVersion; public string pName; public string pEnvironment; public string pDriverPath;
    public string pDataFile; public string pConfigFile; public string pHelpFile; public string pDependentFiles;
    public string pMonitorName; public string pDefaultDataType;
  }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool AddPrinterDriverEx(string pName, uint level, ref DRIVER_INFO_3 info, uint flags);
}
'@
  # AddPrinterDriver wants the files in the spooler's driver directory first (error 3019 otherwise); it moves them
  # into its version folder (x64\3) itself.
  $drvDir = Join-Path $env:windir 'System32\spool\drivers\x64'
  foreach ($f in 'cpplotdrv.dll', 'cpplotdui.dll', 'POS80.ini') { Copy-Item (Join-Path $src $f) $drvDir -Force }
  $info = New-Object LakuSpool+DRIVER_INFO_3
  $info.cVersion = 3
  $info.pName = $DriverName
  $info.pEnvironment = 'Windows x64'
  $info.pDriverPath = Join-Path $drvDir 'cpplotdrv.dll'
  $info.pDataFile = Join-Path $drvDir 'POS80.ini'
  $info.pConfigFile = Join-Path $drvDir 'cpplotdui.dll'
  $APD_COPY_NEW_FILES = 0x8
  if (-not [LakuSpool]::AddPrinterDriverEx($null, 3, [ref]$info, $APD_COPY_NEW_FILES)) {
    throw "AddPrinterDriverEx gagal: Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
  }
  Log "driver $DriverName terpasang"
}

# 2. The queue, on NUL: until the printer's USB port exists.
if (-not (Get-PrinterPort -Name 'NUL:' -ErrorAction SilentlyContinue)) { Add-PrinterPort -Name 'NUL:' }
if (Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue) {
  Log "antrean $PrinterName sudah ada"
} else {
  Add-Printer -Name $PrinterName -DriverName $DriverName -PortName 'NUL:'
  Log "antrean $PrinterName dibuat"
}

# 3. Default printer of this user; Windows stops moving the default to the last printer used.
# SetDefaultPrinter is not supported without a desktop (an SSH session), so the user's default is written the way
# Windows keeps it: Windows\Device = "<name>,winspool,<NeXX:>" from the user's Devices list.
$winKey = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Windows'
Set-ItemProperty $winKey -Name LegacyDefaultPrinterMode -Value 1 -Type DWord
$entry = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Devices' -ErrorAction SilentlyContinue).$PrinterName
if (-not $entry) { $entry = 'winspool,Ne00:' }
Set-ItemProperty $winKey -Name Device -Value "$PrinterName,$entry"
Log "$PrinterName jadi printer default ($PrinterName,$entry)"

# 4. Connect it to the USB port at every logon and start-up (and now, if the printer is already there).
$script = Join-Path $here 'sambung-printer.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""
$triggers = @((New-ScheduledTaskTrigger -AtLogOn), (New-ScheduledTaskTrigger -AtStartup))
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest
Register-ScheduledTask -TaskName 'LakuPOS sambung printer' -Action $action -Trigger $triggers -Principal $principal -Force | Out-Null
Log 'tugas "LakuPOS sambung printer" terdaftar'
& $script -PrinterName $PrinterName
