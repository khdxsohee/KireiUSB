<div align="center">
<!-- PROJECT LOGO -->
<img height="90" alt="KireiUSB" src="https://github.com/user-attachments/assets/5b5e5374-5fde-4338-9532-94409558d3c8" />

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Release](https://img.shields.io/github/v/release/khdxsohee/KireiUSB)](https://github.com/khdxsohee/KireiUSB/releases/latest)
[![Go Version](https://img.shields.io/github/go-mod/go-version/khdxsohee/KireiUSB)](https://go.dev/)
[![Platform](https://img.shields.io/badge/platform-Windows-blue)](https://www.microsoft.com/windows)

**[Download KireiUSB.exe](https://github.com/khdxsohee/KireiUSB/releases/latest/download/KireiUSB.exe)**

A compact USB formatter and bootable-drive writer for Windows, written in Go with a Wails window. The UI is plain HTML/CSS/JS - no React, no bundler, nothing to npm install. It's a single ~12 MB exe that just works.
</div>

## What it does

KireiUSB finds your USB drives automatically and rescans every 2 seconds, so plug/unplug is noticed without clicking refresh. It supports the usual suspects: MBR and GPT partition schemes, FAT32, NTFS, and exFAT filesystems.

Quick format is on by default (instant), but you can uncheck it for a full format that writes every sector - handy if you want to verify the drive surface or securely wipe it. Progress is real-time: the percent comes straight from `format.com` output, plus write speed and ETA during full formats.

Since v0.2 it also writes bootable drives. Hit SELECT, pick an .iso, and the app mounts it and tells you what's inside before you commit to anything:

- **Windows installers, standard mode.** Copies the ISO onto the stick. GPT + FAT32 for UEFI, MBR + NTFS for legacy BIOS (bootsect writes the MBR boot code). If `install.wim` is over 4 GB and you're on FAT32, it gets split into `.swm` parts with DISM so it fits - same trick Rufus uses.
- **Windows To Go.** Applies the image with DISM and builds boot files with bcdboot. You pick the edition (Home / Pro / ...) from a dropdown. It takes a while; that's normal.
- **Linux and other ISOs.** DD mode: the image is written raw to the drive, partition table and all, exactly like `dd`. Format options are disabled here because the ISO brings its own.

There's a target-system readout under the partition scheme (UEFI non-CSM vs BIOS) so you know what you're building for, a bad-block check (1/2/4 passes, read-only scan), and an option to write `autorun.inf` + an icon so the stick shows up named and icon'd in Explorer.

There's a cancel button if you change your mind mid-write (though that can leave the drive partially written - just run it again to fix it). And if you check "Eject when done," the app will safely remove the drive after success.

The status line shows the file currently being copied, with speed and ETA, Rufus-style. The activity log shows the actual `diskpart`, `format`, `dism` and `bootsect` commands it's running, in case you want to see what's happening under the hood. Click the list icon (bottom right) to open it.

## How it works

The backend is Go. Device detection uses PowerShell's `Get-Disk` and `Get-Volume` cmdlets on Windows (also supports `lsblk` on Linux and `diskutil` on macOS, but the write engine is Windows-only). For a plain format, hitting START:

1. Validates the target (can't format FAT32 on drives >32 GB, that's a Windows limit not a choice)
2. Shows a confirmation dialog with drive model and size
3. Writes a `diskpart` script to a temp file, runs it to clean and partition the drive
4. Waits for Windows to assign a drive letter
5. Shells out to `format.com` with your filesystem/cluster/label options
6. Streams progress back to the UI in real-time
7. Verifies the volume is online, optionally ejects it

With an ISO selected, steps 3-5 are followed by the bootable part: the ISO is mounted with Windows' own `Mount-DiskImage` (so UDF Windows installers read fine), files are copied by the app, DISM handles WIM splitting/applying, `bootsect`/`bcdboot` write boot code, and for non-Windows images the app locks/dismounts volumes and writes straight to `\\.\PhysicalDriveN` in DD mode.

All console windows are hidden (`CREATE_NO_WINDOW` flag), so you don't see cmd.exe flashing. The exe asks for admin on launch (manifest set to `requireAdministrator`), so you'll see a UAC prompt - that's because `diskpart` refuses to run otherwise.

The frontend is vanilla HTML/CSS/JS, no framework. It talks to Go via Wails bindings. The UI is intentionally compact: one 480×660 window, single column layout, minimal color palette. If you open `frontend/dist/index.html` directly in a browser (no Wails runtime), it boots a simulation with three fake drives and a fake Windows ISO so you can poke at the UI without touching hardware.

## What doesn't work

- **Windows only for writing.** Detection works on Linux/macOS but the format/bootable engine will tell you no.
- **FAT32 maxes at 32 GB.** That's a `format.com` restriction, not a choice. For plain formats on bigger drives the app switches you to exFAT automatically. For UEFI Windows installs on bigger sticks you currently need a 32 GB or smaller drive; on big drives use MBR + NTFS (BIOS boot). A Rufus-style UEFI:NTFS loader for big drives is future work.
- **DD mode ignores filesystem/label/cluster choices.** The image decides those.
- **Cancelling mid-write can leave the drive half-written.** Just run it again.
- **Windows To Go on a slow stick can take 20+ minutes.** Not a hang.
- **Unsigned exe.** SmartScreen will complain on first run: click "More info → Run anyway."

## Download

**[KireiUSB.exe](https://github.com/khdxsohee/KireiUSB/releases/latest/download/KireiUSB.exe)** (latest release, unsigned)

Run it as administrator - the exe should ask on its own now. If it doesn't, right-click → "Run as administrator."

## Build it yourself

You need Go 1.22+ and the Wails CLI:

```bash
go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.3
```

Then:

```bash
git clone https://github.com/khdxsohee/KireiUSB.git
cd KireiUSB
go mod tidy
wails build
```

The exe lands in `build/bin/KireiUSB.exe`.

**Heads-up:** if you're on a brand-new Go release (1.27+), older Wails versions pin an old `golang.org/x/tools` that won't compile on new Go. We hit exactly this. The fix:

```bash
go get github.com/wailsapp/wails/v2@latest
go mod tidy
```

For hot reload while working on it: `wails dev`.

## Project layout

```
main.go              app entry, window options
app.go               device detection + format engine (diskpart, format.com)
iso_windows.go       bootable engine: ISO mount/analyze, copy, DISM, bootsect, DD write
iso_other.go         non-Windows stubs for the bootable engine
cmd_windows.go       hides console windows when shelling out
cmd_other.go         no-op version for other platforms
frontend/dist/       the whole UI (index.html, style.css, main.js)
build/windows/       manifest + icon used by wails build
```

No bundler, no node_modules, no build step for the frontend. Just hand-written files that get embedded into the exe via Go's `embed.FS`.

## Screenshot
<img width="478" height="656" alt="image" src="https://github.com/user-attachments/assets/5402355b-72d1-486a-9552-85ea1ebff4e4" />

## Safety

Formatting and DD writes wipe the drive permanently. There's a confirm dialog, but it can't save you from picking the wrong disk. Double-check the model and size before you hit Erase. Test on a spare USB stick first if you're not sure.

## License

MIT - see [LICENSE](LICENSE).

## Credits

Built with [Wails](https://wails.io/) and Go. UI design inspired by Rufus but intentionally minimal - no gradients, no AI slop.
