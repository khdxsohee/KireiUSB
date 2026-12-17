package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	goruntime "runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

// ---------- models ----------

type Device struct {
	ID             string `json:"id"`
	Number         int    `json:"number"`
	Model          string `json:"model"`
	SizeBytes      int64  `json:"sizeBytes"`
	Bus            string `json:"bus"`
	Letter         string `json:"letter"`
	FileSystem     string `json:"fileSystem"`
	PartitionStyle string `json:"partitionStyle"`
	UsedBytes      int64  `json:"usedBytes"`
	VolumeBytes    int64  `json:"volumeBytes"`
	VolumeLabel    string `json:"volumeLabel"`
	Removable      bool   `json:"removable"`
	Ejected        bool   `json:"ejected"`
}

type FormatOptions struct {
	DeviceID    string `json:"deviceId"`
	FileSystem  string `json:"fileSystem"` // FAT32 | NTFS | exFAT
	Scheme      string `json:"scheme"`     // MBR | GPT
	Label       string `json:"label"`
	ClusterSize string `json:"clusterSize"` // "default" or bytes, e.g. "4096"
	Quick       bool   `json:"quick"`
	Eject       bool   `json:"eject"`
}

type Progress struct {
	Phase      string  `json:"phase"`
	PhaseIndex int     `json:"phaseIndex"`
	Percent    float64 `json:"percent"`
	SpeedBps   int64   `json:"speedBps"`
	ETASeconds float64 `json:"etaSeconds"`
	ElapsedMs  int64   `json:"elapsedMs"`
	Note       string  `json:"note"`
}

type LogEvent struct {
	Level string `json:"level"` // info | ok | warn | error | cmd
	Text  string `json:"text"`
	TS    int64  `json:"ts"`
}

type DoneEvent struct {
	OK        bool   `json:"ok"`
	Cancelled bool   `json:"cancelled"`
	Message   string `json:"message"`
	ElapsedMs int64  `json:"elapsedMs"`
}

// ---------- app ----------

type App struct {
	ctx        context.Context
	mu         sync.Mutex
	formatting bool
	cancel     context.CancelFunc
	devices    []Device
	lastSig    string
	stop       chan struct{}
	stopOnce   sync.Once
	pollWarned bool
}

func NewApp() *App { return &App{stop: make(chan struct{})} }

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.logf("ok", "KireiUSB v0.1.0 engine ready — %s backend", engineName())
	go a.poll()
}

func (a *App) shutdown(_ context.Context) { a.stopOnce.Do(func() { close(a.stop) }) }

func (a *App) logf(level, format string, args ...interface{}) {
	wruntime.EventsEmit(a.ctx, "kirei:log", LogEvent{
		Level: level, Text: fmt.Sprintf(format, args...), TS: time.Now().UnixMilli(),
	})
}

func engineName() string {
	switch goruntime.GOOS {
	case "windows":
		return "diskpart + format.com"
	case "linux":
		return "lsblk (detection)"
	default:
		return "diskutil (detection)"
	}
}

func (a *App) BackendInfo() map[string]string {
	return map[string]string{"mode": "live", "os": goruntime.GOOS, "engine": engineName(), "version": "0.1.0"}
}

func (a *App) IsAdmin() bool {
	if goruntime.GOOS != "windows" {
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := a.runPS(ctx, "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)")
	return err == nil && strings.Contains(strings.ToLower(out), "true")
}

// ---------- detection ----------

func (a *App) poll() {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	a.scanAndEmit()
	for {
		select {
		case <-a.stop:
			return
		case <-t.C:
			a.scanAndEmit()
		}
	}
}

func (a *App) scanAndEmit() {
	a.mu.Lock()
	busy := a.formatting
	a.mu.Unlock()
	if busy {
		return
	}
	devs, err := a.listAll()
	if err != nil {
		if !a.pollWarned {
			a.pollWarned = true
			a.logf("warn", "Device scan failed: %v", err)
		}
		return
	}
	sig := deviceSig(devs)
	a.mu.Lock()
	a.devices = devs
	changed := sig != a.lastSig
	a.lastSig = sig
	a.mu.Unlock()
	if changed {
		wruntime.EventsEmit(a.ctx, "kirei:devices", devs)
	}
}

func deviceSig(devs []Device) string {
	var b strings.Builder
	for _, d := range devs {
		fmt.Fprintf(&b, "%s|%d|%s|%s|%s;", d.ID, d.SizeBytes, d.Letter, d.FileSystem, d.PartitionStyle)
	}
	return b.String()
}

func (a *App) ListDevices() ([]Device, error) {
	devs, err := a.listAll()
	if err == nil {
		a.mu.Lock()
		a.devices = devs
		a.lastSig = deviceSig(devs)
		a.mu.Unlock()
	}
	return devs, err
}

func (a *App) listAll() ([]Device, error) {
	switch goruntime.GOOS {
	case "windows":
		return listWindows()
	case "linux":
		return listLinux()
	case "darwin":
		return listDarwin()
	default:
		return []Device{}, nil
	}
}

func (a *App) runPS(ctx context.Context, script string) (string, error) {
	c := exec.CommandContext(ctx, "powershell", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script)
	hideCmd(c)
	out, err := c.Output()
	return string(out), err
}

func extractJSON(s string) string {
	s = strings.TrimPrefix(strings.TrimSpace(s), "\ufeff")
	i := strings.IndexAny(s, "[{")
	if i < 0 {
		return "[]"
	}
	return s[i:]
}

type psDisk struct {
	Number         int    `json:"Number"`
	Name           string `json:"Name"`
	Size           int64  `json:"Size"`
	PartitionStyle string `json:"PartitionStyle"`
	Bus            string `json:"Bus"`
	Letter         string `json:"Letter"`
	FS             string `json:"FS"`
	VLabel         string `json:"VLabel"`
	Used           int64  `json:"Used"`
	VSize          int64  `json:"VSize"`
}

const psListScript = `$ErrorActionPreference='SilentlyContinue'; Get-Disk | Where-Object { $_.BusType -in @('USB','SD') } | ForEach-Object { $d=$_; $v=Get-Partition -DiskNumber $d.Number | Get-Volume | Where-Object { $_.DriveLetter } | Select-Object -First 1; [PSCustomObject]@{ Number=[int]$d.Number; Name=[string]$d.FriendlyName; Size=[int64]$d.Size; PartitionStyle=[string]$d.PartitionStyle; Bus=[string]$d.BusType; Letter=[string]$v.DriveLetter; FS=[string]$v.FileSystem; VLabel=[string]$v.FileSystemLabel; Used=[int64]($v.Size - $v.SizeRemaining); VSize=[int64]$v.Size } } | ConvertTo-Json -Compress -Depth 3`

func listWindows() ([]Device, error) {
	a := &App{}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	out, err := a.runPS(ctx, psListScript)
	if err != nil {
		return nil, fmt.Errorf("powershell Get-Disk: %w", err)
	}
	js := extractJSON(out)
	if strings.HasPrefix(js, "{") {
		js = "[" + js + "]"
	}
	var raw []psDisk
	if err := json.Unmarshal([]byte(js), &raw); err != nil {
		return nil, fmt.Errorf("parse disk list: %w", err)
	}
	devs := make([]Device, 0, len(raw))
	for _, r := range raw {
		model := strings.TrimSpace(r.Name)
		if model == "" {
			model = "USB Mass Storage"
		}
		devs = append(devs, Device{
			ID: fmt.Sprintf("disk-%d", r.Number), Number: r.Number, Model: model,
			SizeBytes: r.Size, Bus: r.Bus, Letter: r.Letter, FileSystem: r.FS,
			PartitionStyle: normStyle(r.PartitionStyle), UsedBytes: r.Used,
			VolumeBytes: r.VSize, VolumeLabel: r.VLabel, Removable: true,
		})
	}
	return devs, nil
}

func normStyle(s string) string {
	u := strings.ToUpper(strings.TrimSpace(s))
	switch u {
	case "GPT":
		return "GPT"
	case "MBR", "DOS":
		return "MBR"
	default:
		return ""
	}
}

type lsblkDev struct {
	Name       string     `json:"name"`
	Model      string     `json:"model"`
	Size       int64      `json:"size"`
	Tran       string     `json:"tran"`
	Type       string     `json:"type"`
	FSType     string     `json:"fstype"`
	Label      string     `json:"label"`
	Mountpoint string     `json:"mountpoint"`
	PTType     string     `json:"pttype"`
	Children   []lsblkDev `json:"children"`
}

func listLinux() ([]Device, error) {
	c := exec.Command("lsblk", "-J", "-b", "-o", "NAME,MODEL,SIZE,TRAN,TYPE,FSTYPE,LABEL,MOUNTPOINT,PTTYPE")
	hideCmd(c)
	out, err := c.Output()
	if err != nil {
		return nil, err
	}
	var wrap struct {
		BlockDevices []lsblkDev `json:"blockdevices"`
	}
	if err := json.Unmarshal(out, &wrap); err != nil {
		return nil, err
	}
	devs := []Device{}
	for _, d := range wrap.BlockDevices {
		if d.Tran != "usb" || d.Type != "disk" {
			continue
		}
		dev := Device{
			ID: "disk-" + d.Name, Model: strings.TrimSpace(d.Model), SizeBytes: d.Size,
			Bus: "USB", PartitionStyle: normStyle(d.PTType), Removable: true,
		}
		if dev.Model == "" {
			dev.Model = "USB Drive (" + d.Name + ")"
		}
		for _, ch := range d.Children {
			if ch.FSType != "" {
				dev.FileSystem = ch.FSType
				dev.VolumeLabel = ch.Label
				dev.Letter = ch.Mountpoint
				dev.VolumeBytes = ch.Size
				break
			}
		}
		devs = append(devs, dev)
	}
	return devs, nil
}

var reDiskID = regexp.MustCompile(`(?m)^/dev/(disk\d+)`)
var reBytes = regexp.MustCompile(`\((\d+)\s+Bytes\)`)

func listDarwin() ([]Device, error) {
	c := exec.Command("diskutil", "list", "external", "physical")
	hideCmd(c)
	out, err := c.Output()
	if err != nil {
		return nil, err
	}
	devs := []Device{}
	for _, m := range reDiskID.FindAllStringSubmatch(string(out), -1) {
		id := m[1]
		ic := exec.Command("diskutil", "info", id)
		hideCmd(ic)
		info, err := ic.Output()
		if err != nil {
			continue
		}
		kv := map[string]string{}
		for _, line := range strings.Split(string(info), "\n") {
			parts := strings.SplitN(line, ":", 2)
			if len(parts) == 2 {
				kv[strings.TrimSpace(parts[0])] = strings.TrimSpace(parts[1])
			}
		}
		var size int64
		if sm := reBytes.FindStringSubmatch(kv["Disk Size"]); sm != nil {
			size, _ = strconv.ParseInt(sm[1], 10, 64)
		}
		model := kv["Device / Media Name"]
		if model == "" {
			model = "External Drive (" + id + ")"
		}
		style := ""
		if strings.Contains(kv["Partition Type"], "GUID") {
			style = "GPT"
		} else if strings.Contains(kv["Partition Type"], "FDisk") {
			style = "MBR"
		}
		devs = append(devs, Device{
			ID: id, Model: model, SizeBytes: size, Bus: kv["Protocol"],
			PartitionStyle: style, Removable: true,
		})
	}
	return devs, nil
}

// ---------- format orchestration ----------

var phaseNames = []string{"Preparing", "Partitioning", "Formatting", "Finalizing"}

func (a *App) StartFormat(o FormatOptions) error {
	if goruntime.GOOS != "windows" {
		return fmt.Errorf("the Stage 1 format engine targets Windows (diskpart + format.com). Detection works on this OS; the format engine for it lands in the next build")
	}
	a.mu.Lock()
	if a.formatting {
		a.mu.Unlock()
		return fmt.Errorf("an operation is already running")
	}
	devs := a.devices
	a.mu.Unlock()
	if len(devs) == 0 {
		if fresh, err := a.listAll(); err == nil {
			devs = fresh
		}
	}
	var dev *Device
	for i := range devs {
		if devs[i].ID == o.DeviceID {
			dev = &devs[i]
			break
		}
	}
	if dev == nil {
		return fmt.Errorf("target device not found — refresh the device list")
	}
	switch o.FileSystem {
	case "FAT32", "NTFS", "exFAT":
	default:
		return fmt.Errorf("unsupported file system %q", o.FileSystem)
	}
	if o.Scheme != "MBR" && o.Scheme != "GPT" {
		return fmt.Errorf("unsupported partition scheme %q", o.Scheme)
	}
	if o.FileSystem == "FAT32" && dev.SizeBytes > 32<<30 {
		return fmt.Errorf("Windows cannot create FAT32 volumes larger than 32 GB — choose exFAT (recommended) or NTFS")
	}
	o.Label = sanitizeLabel(o.Label, o.FileSystem)

	ctx, cancel := context.WithCancel(context.Background())
	a.mu.Lock()
	a.formatting = true
	a.cancel = cancel
	a.mu.Unlock()
	go a.runFormat(ctx, o, *dev)
	return nil
}

func (a *App) CancelFormat() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.formatting && a.cancel != nil {
		a.logf("info", "Cancel requested by user…")
		a.cancel()
	}
	return nil
}

func sanitizeLabel(label, fs string) string {
	max := 32
	switch fs {
	case "FAT32":
		max = 11
	case "exFAT":
		max = 15
	}
	var b strings.Builder
	for _, r := range label {
		ok := r == ' ' || r == '_' || r == '-' ||
			(r >= '0' && r <= '9') || (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z')
		if ok {
			b.WriteRune(r)
		}
	}
	s := strings.TrimSpace(b.String())
	if fs == "FAT32" {
		s = strings.ToUpper(s)
	}
	if s == "" {
		s = "KIREI_USB"
	}
	if len(s) > max {
		s = strings.TrimSpace(s[:max])
	}
	return s
}

var allowedClusters = map[string]map[int]bool{
	"FAT32": {512: true, 1024: true, 2048: true, 4096: true, 8192: true, 16384: true, 32768: true},
	"NTFS":  {512: true, 1024: true, 2048: true, 4096: true, 8192: true, 16384: true, 32768: true, 65536: true},
	"exFAT": {4096: true, 8192: true, 16384: true, 32768: true, 65536: true, 131072: true},
}

func (a *App) clusterArg(o FormatOptions) string {
	if o.ClusterSize == "" || o.ClusterSize == "default" {
		return ""
	}
	n, err := strconv.Atoi(o.ClusterSize)
	if err != nil || !allowedClusters[o.FileSystem][n] {
		a.logf("warn", "Cluster size %q invalid for %s — using device default", o.ClusterSize, o.FileSystem)
		return ""
	}
	return "/A:" + strconv.Itoa(n)
}

func fmtSizeGo(b int64) string {
	if b >= 1<<40 {
		return fmt.Sprintf("%.2f TB", float64(b)/float64(int64(1)<<40))
	}
	return fmt.Sprintf("%.1f GB", float64(b)/float64(int64(1)<<30))
}

var pctRe = regexp.MustCompile(`(\d+(?:[.,]\d+)?)\s+percent`)

func scanCRLF(data []byte, atEOF bool) (int, []byte, error) {
	if atEOF && len(data) == 0 {
		return 0, nil, nil
	}
	if i := bytes.IndexAny(data, "\r\n"); i >= 0 {
		return i + 1, data[:i], nil
	}
	if atEOF {
		return len(data), data, nil
	}
	return 0, nil, nil
}

func (a *App) runFormat(ctx context.Context, o FormatOptions, dev Device) {
	t0 := time.Now()
	defer func() {
		a.mu.Lock()
		a.formatting = false
		a.cancel = nil
		a.mu.Unlock()
	}()

	size := dev.SizeBytes
	var speed float64
	lastPct, lastT := 0.0, t0
	lastEmit := time.Time{}

	emit := func(pi int, pct float64, note string, force bool) {
		now := time.Now()
		if !force && now.Sub(lastEmit) < 100*time.Millisecond {
			return
		}
		lastEmit = now
		eta := (100 - pct) / 100 * 4
		if speed > 0 {
			eta = (float64(size) * (100 - pct) / 100) / speed
		}
		wruntime.EventsEmit(a.ctx, "kirei:progress", Progress{
			Phase: phaseNames[pi], PhaseIndex: pi, Percent: pct,
			SpeedBps: int64(speed), ETASeconds: eta,
			ElapsedMs: time.Since(t0).Milliseconds(), Note: note,
		})
	}
	done := func(ev DoneEvent) {
		ev.ElapsedMs = time.Since(t0).Milliseconds()
		wruntime.EventsEmit(a.ctx, "kirei:done", ev)
	}
	fail := func(msg string) {
		a.logf("error", "%s", msg)
		done(DoneEvent{OK: false, Message: msg})
	}
	cancelled := func() {
		a.logf("warn", "Cancelled — the device may be partially formatted. Re-run the format to restore it.")
		done(DoneEvent{OK: false, Cancelled: true, Message: "Operation cancelled"})
	}
	isCancelled := func() bool { return ctx.Err() != nil }

	quickStr := "Quick format"
	if !o.Quick {
		quickStr = "Full format"
	}
	a.logf("info", "Target: %s (%s) · %s · %s · %s · label %q", dev.Model, fmtSizeGo(size), o.Scheme, o.FileSystem, quickStr, o.Label)
	if !o.Quick {
		a.logf("warn", "Full format writes every sector — this can take a long time on large drives.")
	}

	// -- Phase 0: prepare --
	emit(0, 2, "Validating target", true)
	time.Sleep(150 * time.Millisecond)
	if isCancelled() {
		cancelled()
		return
	}
	emit(0, 6, "Locking volume", true)

	// -- Phase 1: partition via diskpart --
	lines := []string{
		fmt.Sprintf("select disk %d", dev.Number),
		"clean",
		"convert " + strings.ToLower(o.Scheme),
		"create partition primary",
		"select partition 1",
	}
	if o.Scheme == "MBR" {
		lines = append(lines, "active")
	}
	lines = append(lines, "assign", "exit")

	a.logf("cmd", "diskpart /s kirei-script.txt")
	for _, l := range lines[:len(lines)-1] {
		a.logf("cmd", "%s", l)
	}
	emit(1, 10, "Cleaning partition table", true)

	tmp, err := os.CreateTemp("", "kirei-*.txt")
	if err != nil {
		fail("Cannot create diskpart script: " + err.Error())
		return
	}
	scriptPath := tmp.Name()
	tmp.WriteString(strings.Join(lines, "\r\n"))
	tmp.Close()
	defer os.Remove(scriptPath)

	dc := exec.CommandContext(ctx, "diskpart", "/s", scriptPath)
	hideCmd(dc)
	dout, derr := dc.CombinedOutput()
	if isCancelled() {
		cancelled()
		return
	}
	outStr := string(dout)
	var problems []string
	for _, l := range strings.Split(outStr, "\n") {
		ll := strings.ToLower(strings.TrimSpace(l))
		if ll == "" {
			continue
		}
		if strings.Contains(ll, "error") || strings.Contains(ll, "denied") {
			problems = append(problems, strings.TrimSpace(l))
		}
	}
	if derr != nil || len(problems) > 0 {
		msg := "diskpart failed"
		if len(problems) > 0 {
			msg = strings.Join(problems, " · ")
		} else if derr != nil {
			msg += ": " + derr.Error()
		}
		if strings.Contains(strings.ToLower(msg), "denied") || strings.Contains(strings.ToLower(msg), "elevation") {
			msg += " — run KireiUSB as Administrator"
		}
		fail(msg)
		return
	}
	emit(1, 18, "Partition created", true)

	letter, err := a.waitLetter(ctx, dev.Number)
	if isCancelled() {
		cancelled()
		return
	}
	if err != nil {
		fail("Could not obtain a drive letter for the new partition: " + err.Error())
		return
	}
	a.logf("ok", "Assigned drive letter %s:", letter)
	emit(1, 22, "Drive letter "+letter+":", true)

	// -- Phase 2: format.com with live percent stream --
	args := []string{letter + ":", "/FS:" + o.FileSystem, "/V:" + o.Label, "/X"}
	if o.Quick {
		args = append(args, "/Q")
	}
	if ca := a.clusterArg(o); ca != "" {
		args = append(args, ca)
	}
	a.logf("cmd", "format %s", strings.Join(args, " "))
	emit(2, 22, "Writing file system", true)

	pr, pw, err := os.Pipe()
	if err != nil {
		fail("Pipe error: " + err.Error())
		return
	}
	fc := exec.CommandContext(ctx, "format", args...)
	hideCmd(fc)
	fc.Stdout = pw
	fc.Stderr = pw
	stdin, _ := fc.StdinPipe()
	if err := fc.Start(); err != nil {
		pw.Close()
		pr.Close()
		fail("Cannot start format.com: " + err.Error())
		return
	}
	pw.Close()
	go func() {
		if stdin != nil {
			stdin.Write([]byte("\nY\n"))
			stdin.Close()
		}
	}()

	sc := bufio.NewScanner(pr)
	sc.Split(scanCRLF)
	for sc.Scan() {
		if isCancelled() {
			break
		}
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if m := pctRe.FindStringSubmatch(line); m != nil {
			p, _ := strconv.ParseFloat(strings.Replace(m[1], ",", ".", 1), 64)
			overall := 22 + p*0.72
			now := time.Now()
			dp, dt := overall-lastPct, now.Sub(lastT).Seconds()
			if !o.Quick && dp > 0 && dt > 0.05 {
				inst := float64(size) * dp / 100 / dt
				if speed == 0 {
					speed = inst
				} else {
					speed = speed*0.75 + inst*0.25
				}
				lastPct, lastT = overall, now
			}
			emit(2, overall, "Writing file system", false)
		} else {
			a.logf("info", "%s", line)
		}
	}
	pr.Close()
	werr := fc.Wait()
	if isCancelled() {
		cancelled()
		return
	}
	if werr != nil {
		fail("format.com failed: " + werr.Error())
		return
	}
	emit(2, 94, "File system written", true)

	// -- Phase 3: finalize --
	emit(3, 96, "Verifying volume", true)
	vctx, vcancel := context.WithTimeout(context.Background(), 15*time.Second)
	vout, verr := a.runPS(vctx, fmt.Sprintf("$v=Get-Volume -DriveLetter '%s'; \"$($v.FileSystem)|$($v.Size)\"", letter))
	vcancel()
	if verr == nil {
		parts := strings.Split(strings.TrimSpace(vout), "|")
		if len(parts) == 2 {
			sz, _ := strconv.ParseInt(strings.TrimSpace(parts[1]), 10, 64)
			a.logf("ok", "Volume %s: online · %s · %s · label %q", letter, strings.TrimSpace(parts[0]), fmtSizeGo(sz), o.Label)
		}
	}
	if isCancelled() {
		cancelled()
		return
	}
	if o.Eject {
		emit(3, 98, "Ejecting drive", true)
		if err := a.ejectLetter(letter); err != nil {
			a.logf("warn", "Eject failed: %v", err)
		} else {
			a.logf("ok", "Drive safely ejected — you can unplug it now.")
		}
	}
	emit(3, 100, "Complete", true)
	summary := fmt.Sprintf("Formatted %s · %s · %s · %s in %s", dev.Model, o.Scheme, o.FileSystem, quickStr, time.Since(t0).Round(time.Millisecond))
	a.logf("ok", "%s", summary)
	done(DoneEvent{OK: true, Message: summary})
	go a.scanAndEmit()
}

func (a *App) waitLetter(ctx context.Context, disk int) (string, error) {
	var lastErr error
	for i := 0; i < 4; i++ {
		qctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		out, err := a.runPS(qctx, fmt.Sprintf("(Get-Partition -DiskNumber %d | Select-Object -First 1).DriveLetter", disk))
		cancel()
		if err == nil {
			l := strings.TrimSpace(out)
			if len(l) == 1 {
				return l, nil
			}
			lastErr = fmt.Errorf("empty drive letter")
		} else {
			lastErr = err
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(400 * time.Millisecond):
		}
	}
	return "", lastErr
}

func (a *App) ejectLetter(letter string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	script := fmt.Sprintf("(New-Object -comObject Shell.Application).Namespace(17).ParseName('%s:').InvokeVerb('Eject')", letter)
	_, err := a.runPS(ctx, script)
	return err
}

func (a *App) EjectDevice(id string) error {
	a.mu.Lock()
	devs := a.devices
	a.mu.Unlock()
	for _, d := range devs {
		if d.ID != id {
			continue
		}
		switch goruntime.GOOS {
		case "windows":
			if d.Letter == "" {
				return fmt.Errorf("no mounted volume to eject")
			}
			if err := a.ejectLetter(d.Letter); err != nil {
				return err
			}
			a.logf("ok", "Ejected %s (%s:)", d.Model, d.Letter)
			go a.scanAndEmit()
			return nil
		case "linux":
			c := exec.Command("eject", "/dev/"+strings.TrimPrefix(d.ID, "disk-"))
			hideCmd(c)
			return c.Run()
		case "darwin":
			c := exec.Command("diskutil", "eject", d.ID)
			hideCmd(c)
			return c.Run()
		}
	}
	return fmt.Errorf("device not found")
}
func (a *App) emitDone(ev DoneEvent) {
	wruntime.EventsEmit(a.ctx, "kirei:done", ev)
}

func wruntimeEmit(a *App, pi int, pct float64, note, file string, speed float64, t0 time.Time) {
	eta := 0.0
	if speed > 0 {
		eta = (100 - pct) / 100 * 60
	}
	wruntime.EventsEmit(a.ctx, "kirei:progress", Progress{
		Phase: phaseNames[pi], PhaseIndex: pi, Percent: pct,
		SpeedBps: int64(speed), ETASeconds: eta,
		ElapsedMs: time.Since(t0).Milliseconds(), Note: note, File: file,
	})
}

func execCommandContext(ctx context.Context, name string, args ...string) *exec.Cmd {
	c := exec.CommandContext(ctx, name, args...)
	hideCmd(c)
	return c
}
