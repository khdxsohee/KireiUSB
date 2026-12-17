//go:build windows

package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

func escPS(s string) string { return strings.ReplaceAll(s, "'", "''") }

func (a *App) mountISO(path string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	p := escPS(path)
	script := fmt.Sprintf("Mount-DiskImage -ImagePath '%s' | Out-Null; (Get-DiskImage -ImagePath '%s' | Get-Volume | Select-Object -First 1).DriveLetter", p, p)
	for i := 0; i < 5; i++ {
		out, err := a.runPS(ctx, script)
		if err == nil {
			l := strings.TrimSpace(out)
			if len(l) == 1 {
				return l, nil
			}
		}
		time.Sleep(500 * time.Millisecond)
	}
	return "", fmt.Errorf("could not mount ISO (is the file a valid image?)")
}

func (a *App) dismountISO(path string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	a.runPS(ctx, fmt.Sprintf("Dismount-DiskImage -ImagePath '%s' | Out-Null", escPS(path)))
}

func (a *App) analyzeISO(path string) (ISOInfo, error) {
	info := ISOInfo{Path: path, Name: filepath.Base(path), Type: "other"}
	st, err := os.Stat(path)
	if err != nil {
		return info, fmt.Errorf("cannot read ISO: %w", err)
	}
	if st.IsDir() {
		return info, fmt.Errorf("path is a folder, not an ISO file")
	}
	mnt, err := a.mountISO(path)
	if err != nil {
		return info, err
	}
	defer a.dismountISO(path)

	root := mnt + ":\\"
	var total int64
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() {
			if fi, e := d.Info(); e == nil {
				total += fi.Size()
			}
		}
		return nil
	})
	info.SizeBytes = total

	exists := func(rel string) bool { _, e := os.Stat(filepath.Join(root, rel)); return e == nil }
	switch {
	case exists("sources\\install.wim") || exists("sources\\install.esd"):
		info.Type = "windows"
		info.WIMPath = filepath.Join(root, "sources", "install.wim")
		if !exists("sources\\install.wim") {
			info.WIMPath = filepath.Join(root, "sources", "install.esd")
		}
		if fi, e := os.Stat(info.WIMPath); e == nil {
			info.WIMSize = fi.Size()
		}
		info.Editions = a.wimEditions(info.WIMPath)
	case exists("isolinux") || exists("casper") || exists("live") || exists("boot\\grub") || exists("EFI\\BOOT\\grubx64.efi"):
		info.Type = "linux"
	}

	vctx, vcancel := context.WithTimeout(context.Background(), 15*time.Second)
	vout, verr := a.runPS(vctx, fmt.Sprintf("(Get-DiskImage -ImagePath '%s' | Get-Volume).FileSystemLabel", escPS(path)))
	vcancel()
	if verr == nil && strings.TrimSpace(vout) != "" {
		info.Label = strings.TrimSpace(vout)
	} else {
		info.Label = strings.TrimSuffix(info.Name, filepath.Ext(info.Name))
	}
	a.logf("ok", "ISO analyzed: %s · %s · %s", info.Name, info.Type, fmtSizeGo(info.SizeBytes))
	return info, nil
}

var reIdx = regexp.MustCompile(`(?i)^\s*Index\s*:\s*(\d+)`)
var reName = regexp.MustCompile(`(?i)^\s*Name\s*:\s*(.+)`)

func (a *App) wimEditions(wim string) []WIMEdition {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	out, err := a.runCmdOutput(ctx, "dism", []string{"/Get-WimInfo", "/WIMFile:" + wim})
	if err != nil {
		return nil
	}
	eds := []WIMEdition{}
	cur := -1
	for _, line := range strings.Split(out, "\n") {
		if m := reIdx.FindStringSubmatch(line); m != nil {
			cur, _ = strconv.Atoi(m[1])
		} else if m := reName.FindStringSubmatch(line); m != nil && cur > 0 {
			eds = append(eds, WIMEdition{Index: cur, Name: strings.TrimSpace(m[1])})
			cur = -1
		}
	}
	return eds
}

func (a *App) runCmdOutput(ctx context.Context, name string, args []string) (string, error) {
	var b strings.Builder
	err := a.runCmdStream(ctx, name, args, func(l string) { b.WriteString(l + "\n") })
	return b.String(), err
}

// ---------- bootable run ----------

func (a *App) runBootable(ctx context.Context, o FormatOptions, dev Device) {
	t0 := time.Now()
	defer func() {
		a.mu.Lock()
		a.formatting = false
		a.cancel = nil
		a.mu.Unlock()
	}()
	var speed float64
	lastPct, lastT := 0.0, t0
	lastEmit := time.Time{}
	emit := func(pi int, pct float64, note, file string, force bool) {
		now := time.Now()
		if !force && now.Sub(lastEmit) < 100*time.Millisecond {
			return
		}
		lastEmit = now
		wruntimeEmit(a, pi, pct, note, file, speed, t0)
	}
	done := func(ev DoneEvent) {
		ev.ElapsedMs = time.Since(t0).Milliseconds()
		a.emitDone(ev)
	}
	fail := func(msg string) { a.logf("error", "%s", msg); done(DoneEvent{OK: false, Message: msg}) }
	cancelled := func() {
		a.logf("warn", "Cancelled — the device may be partially written. Re-run to restore it.")
		done(DoneEvent{OK: false, Cancelled: true, Message: "Operation cancelled"})
	}
	trackSpeed := func(globalPct float64, totalBytes int64) {
		now := time.Now()
		dp, dt := globalPct-lastPct, now.Sub(lastT).Seconds()
		if dp > 0 && dt > 0.05 {
			inst := float64(totalBytes) * dp / 100 / dt
			if speed == 0 {
				speed = inst
			} else {
				speed = speed*0.75 + inst*0.25
			}
			lastPct, lastT = globalPct, now
		}
	}

	a.logf("info", "Bootable target: %s (%s) · ISO %s", dev.Model, fmtSizeGo(dev.SizeBytes), filepath.Base(o.ISOPath))
	emit(0, 1, "Analyzing image", "", true)
	info, err := a.analyzeISO(o.ISOPath)
	if ctx.Err() != nil {
		cancelled()
		return
	}
	if err != nil {
		fail(err.Error())
		return
	}

	if o.BadBlocks > 0 {
		if err := a.badBlockScan(ctx, dev.Number, o.BadBlocks, func(p float64, note string) {
			emit(0, 1+p*0.04, note, "", false)
		}); err != nil {
			if ctx.Err() != nil {
				cancelled()
			} else {
				fail(err.Error())
			}
			return
		}
	}
	emit(0, 6, "Preparing target", "", true)

	// ---- DD mode for non-Windows images ----
	if info.Type != "windows" {
		a.logf("info", "Image is %s — using DD mode (raw write, ISO brings its own partition table)", info.Type)
		if err := a.ddWrite(ctx, dev, o.ISOPath, func(p float64, note string) {
			g := 6 + p*0.86
			trackSpeed(g, info.SizeBytes)
			emit(2, g, note, filepath.Base(o.ISOPath), false)
		}); err != nil {
			if ctx.Err() != nil {
				cancelled()
			} else {
				fail(err.Error())
			}
			return
		}
		emit(3, 96, "Refreshing partition table", "", true)
		rctx, rcancel := context.WithTimeout(context.Background(), 30*time.Second)
		a.runPS(rctx, "Update-HostStorageCache")
		rcancel()
		a.finishBootable(ctx, o, dev, "", emit, done, cancelled, t0, "DD image written")
		return
	}

	// ---- Windows image ----
	splitWIM := o.FileSystem == "FAT32" && info.WIMSize > 4<<30 && o.ImageOption != "wtg"
	if splitWIM {
		a.logf("info", "install.wim is %s (>4 GB) — it will be split into .swm parts for FAT32", fmtSizeGo(info.WIMSize))
	}
	mnt, err := a.mountISO(o.ISOPath)
	if err != nil {
		fail(err.Error())
		return
	}
	defer a.dismountISO(o.ISOPath)

	letter, err := a.partitionAndFormat(ctx, o, dev, true, func(p float64, note string, force bool) {
		emit(1, 6+p*0.19, note, "", force)
	})
	if ctx.Err() != nil {
		cancelled()
		return
	}
	if err != nil {
		fail(err.Error())
		return
	}
	usb := letter + ":\\"

	if o.ImageOption == "wtg" {
		idx := o.WIMIndex
		if idx < 1 {
			idx = 1
		}
		a.logf("cmd", fmt.Sprintf("dism /Apply-Image /ImageFile:%s /Index:%d /ApplyDir:%s", info.WIMPath, idx, usb))
		err = a.runCmdStream(ctx, "dism", []string{"/Apply-Image", "/ImageFile:" + info.WIMPath, fmt.Sprintf("/Index:%d", idx), "/ApplyDir:" + usb}, func(line string) {
			if m := pctAnyRe.FindStringSubmatch(line); m != nil {
				p, _ := strconv.ParseFloat(m[1], 64)
				g := 25 + p*0.62
				trackSpeed(g, info.WIMSize)
				emit(2, g, "Applying image", fmt.Sprintf("install.wim (index %d)", idx), false)
			}
		})
		if ctx.Err() != nil {
			cancelled()
			return
		}
		if err != nil {
			fail("DISM apply failed: " + err.Error())
			return
		}
		emit(2, 88, "Writing boot files", "", true)
		bctx, bcancel := context.WithTimeout(ctx, 5*time.Minute)
		out, berr := a.runCmdOutput(bctx, "bcdboot", []string{usb + "Windows", "/s", letter + ":", "/f", "ALL"})
		bcancel()
		if berr != nil {
			fail("bcdboot failed: " + berr.Error() + " " + out)
			return
		}
		a.logf("ok", "Boot files created (bcdboot /f ALL)")
	} else {
		total := info.SizeBytes
		if splitWIM {
			total -= info.WIMSize
		}
		var copied int64
		skip := map[string]bool{"autorun.inf": true, "system volume information": true, "$recycle.bin": true}
		if splitWIM {
			skip[strings.ToLower("sources\\install.wim")] = true
		}
		a.logf("info", "Copying ISO files to %s:", letter)
		err = filepath.WalkDir(mnt+":\\", func(p string, d fs.DirEntry, werr error) error {
			if werr != nil {
				return nil
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			rel, _ := filepath.Rel(mnt+":\\", p)
			if rel == "." {
				return nil
			}
			lrel := strings.ToLower(rel)
			if skip[lrel] {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			dst := filepath.Join(usb, rel)
			if d.IsDir() {
				return os.MkdirAll(dst, 0755)
			}
			fi, e := d.Info()
			if e != nil {
				return nil
			}
			if err := copyFileCtx(ctx, p, dst, func(n int64) {
				copied += n
				g := 25 + float64(copied)/float64(total)*67
				trackSpeed(g, total)
				emit(2, g, "Copying ISO files", rel+fmt.Sprintf(" (%s)", fmtSizeGo(fi.Size())), false)
			}); err != nil {
				return err
			}
			return nil
		})
		if ctx.Err() != nil {
			cancelled()
			return
		}
		if err != nil {
			fail("Copy failed: " + err.Error())
			return
		}
		if splitWIM {
			emit(2, 86, "Splitting install.wim", "sources/install.swm", true)
			a.logf("cmd", fmt.Sprintf("dism /Split-WIMFile /WIMFile:%s:\\sources\\install.wim /SWMFile:%ssources\\install.swm /FileSize:3800", mnt, usb))
			err = a.runCmdStream(ctx, "dism", []string{"/Split-WIMFile", "/WIMFile:" + mnt + ":\\sources\\install.wim", "/SWMFile:" + usb + "sources\\install.swm", "/FileSize:3800"}, func(line string) {
				if m := pctAnyRe.FindStringSubmatch(line); m != nil {
					p, _ := strconv.ParseFloat(m[1], 64)
					g := 86 + p*0.06
					trackSpeed(g, info.WIMSize)
					emit(2, g, "Splitting install.wim", "sources/install.swm", false)
				}
			})
			if ctx.Err() != nil {
				cancelled()
				return
			}
			if err != nil {
				fail("WIM split failed: " + err.Error())
				return
			}
			a.logf("ok", "install.wim split into install.swm parts")
		}
		if o.Scheme == "MBR" {
			bs := mnt + ":\\boot\\bootsect.exe"
			if _, e := os.Stat(bs); e == nil {
				emit(2, 92, "Writing boot sector", "bootsect /nt60 /mbr", true)
				out, berr := a.runCmdOutput(ctx, bs, []string{"/nt60", letter + ":", "/mbr"})
				if berr != nil {
					fail("bootsect failed: " + berr.Error() + " " + out)
					return
				}
				a.logf("ok", "MBR boot code written (bootsect /nt60 /mbr)")
			} else {
				a.logf("warn", "bootsect.exe not found in ISO — BIOS boot may not work")
			}
		}
	}

	if o.ExtLabel {
		writeExtLabel(usb, o.Label)
	}
	a.finishBootable(ctx, o, dev, letter, emit, done, cancelled, t0, "Bootable drive ready")
}

func (a *App) finishBootable(ctx context.Context, o FormatOptions, dev Device, letter string,
	emit func(int, float64, string, string, bool), done func(DoneEvent), cancelled func(), t0 time.Time, what string) {
	if ctx.Err() != nil {
		cancelled()
		return
	}
	emit(3, 97, "Verifying", "", true)
	if letter != "" {
		vctx, vcancel := context.WithTimeout(context.Background(), 15*time.Second)
		vout, verr := a.runPS(vctx, fmt.Sprintf("$v=Get-Volume -DriveLetter '%s'; \"$($v.FileSystem)|$($v.Size)\"", letter))
		vcancel()
		if verr == nil {
			parts := strings.Split(strings.TrimSpace(vout), "|")
			if len(parts) == 2 {
				sz, _ := strconv.ParseInt(strings.TrimSpace(parts[1]), 10, 64)
				a.logf("ok", "Volume %s: online · %s · %s", letter, strings.TrimSpace(parts[0]), fmtSizeGo(sz))
			}
		}
	}
	if o.Eject && letter != "" {
		emit(3, 99, "Ejecting drive", "", true)
		if err := a.ejectLetter(letter); err != nil {
			a.logf("warn", "Eject failed: %v", err)
		} else {
			a.logf("ok", "Drive safely ejected — you can unplug it now.")
		}
	}
	emit(3, 100, "Complete", "", true)
	summary := fmt.Sprintf("%s · %s · %s in %s", what, dev.Model, o.Scheme, time.Since(t0).Round(time.Millisecond))
	a.logf("ok", "%s", summary)
	done(DoneEvent{OK: true, Message: summary})
	go a.scanAndEmit()
}

func copyFileCtx(ctx context.Context, src, dst string, onChunk func(int64)) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	buf := make([]byte, 1024*1024)
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		n, rerr := in.Read(buf)
		if n > 0 {
			if _, werr := out.Write(buf[:n]); werr != nil {
				return werr
			}
			onChunk(int64(n))
		}
		if rerr == io.EOF {
			return nil
		}
		if rerr != nil {
			return rerr
		}
	}
}

// ---------- DD raw write ----------

const (
	fsctlLockVolume     = 0x00090018
	fsctlDismountVolume = 0x00090020
)

func (a *App) lockVolumes(letters []string) ([]windows.Handle, error) {
	handles := []windows.Handle{}
	for _, l := range letters {
		if l == "" {
			continue
		}
		path, _ := windows.UTF16PtrFromString(`\\.\` + l + `:`)
		h, err := windows.CreateFile(path, windows.GENERIC_READ|windows.GENERIC_WRITE,
			windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
		if err != nil {
			continue
		}
		var ret uint32
		windows.DeviceIoControl(h, fsctlLockVolume, nil, 0, nil, 0, &ret, nil)
		windows.DeviceIoControl(h, fsctlDismountVolume, nil, 0, nil, 0, &ret, nil)
		handles = append(handles, h)
	}
	return handles, nil
}

func (a *App) ddWrite(ctx context.Context, dev Device, isoPath string, emit func(pct float64, note string)) error {
	qctx, qcancel := context.WithTimeout(ctx, 20*time.Second)
	out, _ := a.runPS(qctx, fmt.Sprintf("(Get-Partition -DiskNumber %d).DriveLetter", dev.Number))
	qcancel()
	letters := []string{}
	for _, l := range strings.Fields(out) {
		if len(l) == 1 {
			letters = append(letters, l)
		}
	}
	handles, _ := a.lockVolumes(letters)
	defer func() {
		for _, h := range handles {
			windows.CloseHandle(h)
		}
	}()

	tmp, err := os.CreateTemp("", "kirei-dd-*.txt")
	if err != nil {
		return err
	}
	tmp.WriteString(fmt.Sprintf("select disk %d\r\nclean\r\nexit", dev.Number))
	tmp.Close()
	defer os.Remove(tmp.Name())
	a.logf("cmd", fmt.Sprintf("diskpart: select disk %d / clean", dev.Number))
	dc := execCommandContext(ctx, "diskpart", "/s", tmp.Name())
	if dout, derr := dc.CombinedOutput(); derr != nil && ctx.Err() == nil {
		return fmt.Errorf("diskpart clean failed: %s", string(dout))
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}

	f, err := os.Open(isoPath)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	total := st.Size()

	phys := fmt.Sprintf(`\\.\PhysicalDrive%d`, dev.Number)
	pp, _ := windows.UTF16PtrFromString(phys)
	h, err := windows.CreateFile(pp, windows.GENERIC_READ|windows.GENERIC_WRITE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return fmt.Errorf("cannot open %s: %w", phys, err)
	}
	defer windows.CloseHandle(h)
	a.logf("cmd", "raw write → "+phys)

	buf := make([]byte, 4*1024*1024)
	var writtenTotal int64
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		n, rerr := f.Read(buf)
		if n > 0 {
			var wr uint32
			if werr := windows.WriteFile(h, buf[:n], &wr, nil); werr != nil {
				return fmt.Errorf("write failed at offset %d: %w", writtenTotal, werr)
			}
			writtenTotal += int64(wr)
			emit(float64(writtenTotal)/float64(total)*100, "Writing image (DD)")
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return rerr
		}
	}
	windows.FlushFileBuffers(h)
	emit(100, "Image written")
	a.logf("ok", "DD write complete: %s", fmtSizeGo(writtenTotal))
	return nil
}

// ---------- bad blocks read scan ----------

func (a *App) badBlockScan(ctx context.Context, disk, passes int, emit func(pct float64, note string)) error {
	phys := fmt.Sprintf(`\\.\PhysicalDrive%d`, disk)
	pp, _ := windows.UTF16PtrFromString(phys)
	h, err := windows.CreateFile(pp, windows.GENERIC_READ,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return fmt.Errorf("cannot open %s for read scan: %w", phys, err)
	}
	defer windows.CloseHandle(h)

	gctx, gcancel := context.WithTimeout(ctx, 15*time.Second)
	out, _ := a.runPS(gctx, fmt.Sprintf("(Get-Disk -Number %d).Size", disk))
	gcancel()
	size, _ := strconv.ParseInt(strings.TrimSpace(out), 10, 64)
	if size <= 0 {
		size = 32 << 30
	}

	buf := make([]byte, 1024*1024)
	bad := 0
	for pass := 1; pass <= passes; pass++ {
		a.logf("info", "Bad block check: pass %d/%d (read scan)", pass, passes)
		windows.SetFilePointer(h, 0, nil, windows.FILE_BEGIN)
		var off int64
		for off < size {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			var done uint32
			rerr := windows.ReadFile(h, buf, &done, nil)
			n := int(done)
			if rerr != nil {
				bad++
			}
			off += int64(n)
			if n == 0 && rerr == nil {
				break
			}
			p := (float64(pass-1) + float64(off)/float64(size)) / float64(passes) * 100
			emit(p, fmt.Sprintf("Bad block check %d/%d", pass, passes))
			if rerr != nil && n == 0 {
				off += int64(len(buf))
				windows.SetFilePointer(h, int32(len(buf)), nil, windows.FILE_CURRENT)
			}
		}
	}
	if bad > 0 {
		a.logf("warn", "Bad block check: %d unreadable chunks found — consider replacing this drive", bad)
	} else {
		a.logf("ok", "Bad block check: no read errors")
	}
	return nil
}

// ---------- extended label + icon ----------

func writeExtLabel(usb, label string) {
	ico := logoICO()
	if ico != nil {
		os.WriteFile(filepath.Join(usb, "kirei.ico"), ico, 0644)
	}
	content := "[autorun]\r\nlabel=" + label + "\r\n"
	if ico != nil {
		content += "icon=kirei.ico\r\n"
	}
	os.WriteFile(filepath.Join(usb, "autorun.inf"), []byte(content), 0644)
}

func logoICO() []byte {
	png, err := assets.ReadFile("frontend/dist/logo.png")
	if err != nil || len(png) < 24 || string(png[1:4]) != "PNG" {
		return nil
	}
	w := int(binary.BigEndian.Uint32(png[16:20]))
	h := int(binary.BigEndian.Uint32(png[20:24]))
	bw, bh := byte(w), byte(h)
	if w >= 256 {
		bw = 0
	}
	if h >= 256 {
		bh = 0
	}
	var b bytes.Buffer
	binary.Write(&b, binary.LittleEndian, uint16(0))
	binary.Write(&b, binary.LittleEndian, uint16(1))
	binary.Write(&b, binary.LittleEndian, uint16(1))
	b.Write([]byte{bw, bh, 0, 0})
	binary.Write(&b, binary.LittleEndian, uint16(1))
	binary.Write(&b, binary.LittleEndian, uint16(32))
	binary.Write(&b, binary.LittleEndian, uint32(len(png)))
	binary.Write(&b, binary.LittleEndian, uint32(22))
	b.Write(png)
	return b.Bytes()
}
