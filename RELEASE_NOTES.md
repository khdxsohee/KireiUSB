# KireiUSB v0.1.1

Small release. Mostly branding, plus one fix people were actually hitting.

What changed:

- New logo. The app finally looks like it has an owner: custom icon in the
  title bar, matching exe and taskbar icon, and the wordmark picks up the
  logo's cyan.
- The exe now asks for admin rights on launch (manifest set to
  requireAdministrator). No more forgetting "run as administrator" and then
  wondering why the format failed. Trade-off: you'll see a UAC prompt every
  time you start it. That's on purpose.
- UI accent color (checkboxes, progress bar, START button) now matches the
  logo cyan instead of the old mint green.
- Tightened the gap between the logo and the title text. It was bugging me.

Nothing changed in the format engine. Same diskpart + format.com pipeline,
same behavior. If v0.1.0 worked for you, this is a drop-in replacement.

Unchanged limits:

- Windows only for formatting (detection works on Linux/macOS)
- No bootable ISO yet — that's stage 2
- FAT32 still capped at 32 GB, because Windows says so

Still unsigned, so SmartScreen will complain: More info → Run anyway.