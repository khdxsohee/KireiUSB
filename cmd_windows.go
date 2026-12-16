//go:build windows

package main

import (
	"os/exec"
	"syscall"
)

// hideCmd prevents console windows from flashing while shelling out.
func hideCmd(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x08000000, // CREATE_NO_WINDOW
	}
}