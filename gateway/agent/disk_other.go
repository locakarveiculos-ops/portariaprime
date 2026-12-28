//go:build !linux

package main

// Fora do Linux a ocupação não é medida (a nuvem mostra "indisponível").
func diskUsed(string) *int { return nil }
