# KireiUSB

# KireiUSB - Stage 1 (Core Formatter)

A fast, lightweight, and modern USB drive formatter &amp; bootable media utility built with Go and Wails.

**Stage 1 ships:** live USB auto-detect (2 s polling, connect/disconnect toasts) ·
MBR / GPT partition schemes · FAT32 / NTFS / exFAT with real Windows constraints
(FAT32 ≤ 32 GB, per-FS label rules & cluster sizes) · quick **and** full format ·
real-time progress streamed from `format.com` (percent, MB/s, ETA, phase stepper) ·
cancel, eject-when-done, activity log, admin-elevation check.
Bootable ISO is deliberately parked as **Stage 2** (visible, locked row in the UI).

## Run

```bash
cd kireiusb
go mod tidy
wails dev        # hot-reload development
wails build      # production binary → build/bin/KireiUSB(.exe)