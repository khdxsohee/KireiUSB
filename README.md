# KireiUSB

A compact USB formatter for Windows, written in Go with a Wails window.
The UI is plain HTML/CSS/JS - no React, no bundler, nothing to npm install.

This is stage 1 of a two-stage plan. Stage 1 formats drives. Stage 2
(bootable ISO writing) isn't done yet - there's a disabled checkbox in
the UI so it's obvious what's coming.

## What works

- Finds USB drives on its own, rescans every 2 seconds, notices plug/unplug
- MBR or GPT partition schemes
- FAT32, NTFS, exFAT
- Quick format by default; uncheck it for a full format
- Real progress: the percent comes straight from format.com, plus write
  speed and ETA during full formats
- Cancel mid-format, eject-when-done option
- Activity log with the actual diskpart/format commands, if you want to
  see what's happening (list icon, bottom right)

## Limits worth knowing

- Formatting is Windows-only. It shells out to diskpart and format.com.
  Detection also works on Linux (lsblk) and macOS (diskutil), but the
  format engine will tell you no.
- FAT32 maxes out at 32 GB. That's a Windows restriction, not a choice.
  On bigger drives the app switches you to exFAT automatically.
- Run it as administrator. diskpart refuses otherwise. The app checks
  and warns you, and the release exe asks for elevation on launch.
- Cancelling mid-format can leave the drive half-written. Just format
  it again.

## Download

Grab `KireiUSB.exe` from the [Releases](../../releases) page.
It's unsigned, so SmartScreen will warn you: **More info → Run anyway**.

## Building it yourself

You need Go 1.22+ and the Wails CLI:

    go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.3

Then:

    git clone https://github.com/yourname/KireiUSB.git
    cd KireiUSB
    go mod tidy
    wails build

The exe lands in `build/bin/KireiUSB.exe`.

Heads-up if you're on a brand-new Go release: older Wails versions pin an
old `golang.org/x/tools` that won't compile on new Go. We hit exactly this
on Go 1.27. The fix:

    go get github.com/wailsapp/wails/v2@latest
    go mod tidy

For hot reload while working on it: `wails dev`.

## Poke at the UI without Go

Open `frontend/dist/index.html` in any browser. With no Wails runtime it
boots a simulation with three fake drives - everything clicks, nothing
touches your hardware. Handy for UI work.

## Layout

    main.go              app entry, window options
    app.go               device detection + format engine
    cmd_windows.go       hides console windows when shelling out
    cmd_other.go         no-op version for other platforms
    frontend/dist/       the whole UI (index.html, style.css, main.js)
    build/windows/       manifest + icon used by wails build

## Safety

Formatting wipes the drive. There's a confirm dialog, but it can't save
you from picking the wrong disk. Check the model and size before you
hit Erase.

## License

MIT - see [LICENSE](LICENSE).