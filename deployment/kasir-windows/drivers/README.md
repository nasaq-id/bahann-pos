# Printer and scanner drivers

Put the Windows driver for the receipt printer here before going on site, so nothing has to be downloaded there.

Only use a driver from an official source:
- the CD or flash drive in the printer box, or
- a link from Iware itself (the Iware official store, or the seller's official support).

Third-party driver sites (for example generic "Xprinter" driver mirrors) were checked on 27 Nov 2026 and not used:
they say themselves that rebadged printers are not guaranteed to match, and the file would run on the client's PC.

Files in this folder are not committed (see `.gitignore`): vendor installers are large binaries with their own
licence. Copy this whole `kasir-windows` folder to a flash drive for the visit.

The barcode scanner (Metrologic, USB) works as a keyboard and needs no driver.

| Device | Model | Driver file | Source | Checked |
|---|---|---|---|---|
| Receipt printer | Iware XS80 (USB `0418:5011`, reports as "POS-80") | `Windows POS80Setup_20220415.zip` (contains `POS80Setup_20220415.exe`; pick model **POS80** when it asks); manual `Thermal Printer_80mm XS-80 (X Series).pdf` | Iware's driver Google Drive, linked from Iware's official site (folder "1. Iware Driver" → 9. Thermal Printer 80mm → 1. Iware → XS-80 Driver → Driver XS-80 → Driver, https://drive.google.com/drive/folders/1l_mhE2aIQBXTqCheKYKusIw69FQrWrwm) | 1 Dec 2026: zip sha256 `3e9a8a22…fe44a`; self-extracting installer with `cpoem.inf`/`cpoem.cat` and a POS80 model; not code-signed; installed on Mr Bengkel's PC 2 Dec 2026 with `printer-pos80.ps1` from `POS80/` (`cpplotdrv.dll` sha256 `6b6b2146…fd657`, `cpplotdui.dll` `fb2ddc62…f78c`, `POS80.ini` `4832b29b…cf13`) |
