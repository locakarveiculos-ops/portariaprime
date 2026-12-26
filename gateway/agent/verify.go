package main

// Verificação de comando antes de qualquer execução. Recusa: sem assinatura, assinatura inválida (Ed25519 da nuvem,
// chave fixada no pareamento), outro gateway, vencido (com tolerância de relógio), nonce repetido, sequência antiga.
// O nonce e a sequência são gravados ANTES de executar: um reinício no meio não permite repetir o comando.

import (
	"crypto/ed25519"
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"
	"time"
)

type Command struct {
	ID        string `json:"id"`
	DeviceID  string `json:"device_id"`
	Action    string `json:"action"`
	Seq       int64  `json:"seq"`
	Nonce     string `json:"nonce"`
	ExpiresAt string `json:"expires_at"`
	Simulated bool   `json:"simulated"`
	Signature string `json:"signature"`
}

// Canonical deve ser idêntico a api/_lib/command-sign.ts.
func Canonical(gatewayID string, c Command) (string, error) {
	t, err := time.Parse(time.RFC3339Nano, c.ExpiresAt)
	if err != nil {
		return "", fmt.Errorf("validade inválida")
	}
	return strings.Join([]string{"pp-cmd-v1", gatewayID, c.ID, c.DeviceID, c.Action, strconv.FormatInt(c.Seq, 10), c.Nonce,
		t.UTC().Format("2006-01-02T15:04:05.000Z")}, "\n"), nil
}

type RejectError struct{ Why string }

func (e RejectError) Error() string { return "comando recusado: " + e.Why }

// Accept valida e registra (nonce + seq) o comando. Só depois disso o driver pode executar.
func Accept(st *Store, c Command, now time.Time, skew time.Duration) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	if c.Signature == "" {
		return RejectError{"sem assinatura"}
	}
	pub, err := base64.StdEncoding.DecodeString(st.S.CommandPublicKey)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return RejectError{"chave pública ausente"}
	}
	sig, err := base64.StdEncoding.DecodeString(c.Signature)
	if err != nil {
		return RejectError{"assinatura malformada"}
	}
	msg, err := Canonical(st.S.GatewayID, c)
	if err != nil {
		return RejectError{err.Error()}
	}
	if !ed25519.Verify(ed25519.PublicKey(pub), []byte(msg), sig) {
		return RejectError{"assinatura inválida"}
	}
	exp, _ := time.Parse(time.RFC3339Nano, c.ExpiresAt)
	if now.After(exp.Add(skew)) {
		return RejectError{"vencido"}
	}
	if _, seen := st.S.Nonces[c.Nonce]; seen {
		return RejectError{"nonce repetido"}
	}
	if c.Seq <= st.S.LastSeq {
		return RejectError{"sequência antiga"}
	}
	st.S.Nonces[c.Nonce] = exp
	st.S.LastSeq = c.Seq
	return writeAtomic(st.path, st.S)
}
