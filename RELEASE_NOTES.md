# KireiUSB v0.2.0 - bootable ISO support

Stage 2 is here. The tool can now write bootable drives, not just empty ones.

What's new:

- Boot selection row with a SELECT button. Pick an .iso and the app mounts it,
  looks inside, and tells you what it is (Windows installer, Linux live image,
  or something else) before you commit to anything.
- Windows installers, standard mode: copies the ISO onto the stick.
  GPT + FAT32 for UEFI, MBR + NTFS for legacy BIOS (bootsect writes the MBR
  boot code). If install.wim is over 4 GB and you're on FAT32, it gets split
  into .swm parts with DISM so it fits - same trick Rufus uses.
- Windows To Go: applies the image with DISM and builds boot files with
  bcdboot. You pick the edition (Home / Pro / ...) from a dropdown.
  It takes a while. That's normal, not a hang.
- Linux and other ISOs: DD mode. The image is written raw to the drive,
  partition table and all, exactly like dd. Format options are disabled in
  this mode because the ISO brings its own.
- Target system readout under the partition scheme (UEFI non-CSM vs BIOS),
  so you know what you're building for.
- Check device for bad blocks, 1 / 2 / 4 passes. It's a read scan: it reads
  the whole stick and reports unreadable chunks. It does not write patterns. 
- Create extended label and icon files: writes autorun.inf plus a kirei.ico
  generated from the app logo, so the stick shows up named and icon'd
  in Explorer.
- The status line now shows the file currently being copied, with speed and
  ETA, Rufus-style.

Under the hood: ISOs are mounted with Windows' own Mount-DiskImage (so UDF
Windows installers read fine), the app copies the files, DISM does the WIM
splitting/applying, bootsect/bcdboot handle boot code, and DD mode
locks/dismounts volumes then writes straight to \\.\PhysicalDriveN.

Known limits, straight up:

- Writing is still Windows-only.
- FAT32 is still capped at 32 GB by format.com. For UEFI Windows installs on
  bigger sticks you currently need a 32 GB or smaller drive; on big drives
  use MBR + NTFS (BIOS boot). A Rufus-style UEFI:NTFS loader for big drives
  is future work.
- DD mode ignores filesystem / label / cluster choices - the image decides.
- Cancelling mid-write can leave a half-written stick. Re-run to fix it.
- Windows To Go on a slow stick can take 20+ minutes.
- The exe is unsigned, so SmartScreen will warn: More info → Run anyway.

Everything from v0.1.x still works unchanged: plain quick/full formats,
hotplug detection, cancel, eject, activity log.

Suggested test order: plain format first, then a small Linux ISO (DD mode),
then a Windows ISO on a spare stick. If something fails, open the log
(list icon), copy it, and paste it into an issue.