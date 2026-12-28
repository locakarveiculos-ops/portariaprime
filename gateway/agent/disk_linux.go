package main

import "syscall"

func diskUsed(dir string) *int {
	var s syscall.Statfs_t
	if syscall.Statfs(dir, &s) != nil || s.Blocks == 0 {
		return nil
	}
	n := int(100 - s.Bavail*100/s.Blocks)
	return &n
}
