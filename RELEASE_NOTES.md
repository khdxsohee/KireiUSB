First public build. KireiUSB is a small USB formatter for Windows —
Go backend, Wails window, plain HTML/CSS/JS frontend.

What's in:

- Automatic USB detection with hotplug (2 second poll)
- MBR / GPT partition schemes
- FAT32 / NTFS / exFAT, with Windows' own limits enforced
  (FAT32 capped at 32 GB, label length rules per filesystem)
- Quick format and full format
- Live progress streamed from format.com — percent, speed, ETA
- Cancel, eject when done, copyable activity log
- Elevation check with a warning if you're not running as admin

Known limits:

- Windows only for formatting. Linux/macOS detect drives but can't format yet.
- No ISO writing yet — that's stage 2.
- Cancelling a format can leave the drive partially written. Reformat to fix.
- The exe isn't code-signed, so SmartScreen will flag it:
  More info → Run anyway.

Download KireiUSB.exe below and run it as administrator (it should ask
on its own). Try it on a spare stick first — formatting is not reversible.

Found a bug? Open the log (list icon), copy it, paste it into an issue.