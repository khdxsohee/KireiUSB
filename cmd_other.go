//go:build !windows

package main

import "os/exec"

func hideCmd(c *exec.Cmd) {}
