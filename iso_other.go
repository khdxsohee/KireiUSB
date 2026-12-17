//go:build !windows

package main

import (
	"context"
	"fmt"
)

func (a *App) analyzeISO(path string) (ISOInfo, error) {
	return ISOInfo{}, fmt.Errorf("ISO analysis requires Windows (Mount-DiskImage)")
}

func (a *App) runBootable(ctx context.Context, o FormatOptions, dev Device) {
	a.mu.Lock()
	a.formatting = false
	a.cancel = nil
	a.mu.Unlock()
	a.logf("error", "Bootable writing requires Windows")
	a.emitDone(DoneEvent{OK: false, Message: "Bootable writing requires Windows"})
}
