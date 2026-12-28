package main

// Estado local persistente do agente: credencial (só aqui), chave pública dos comandos fixada no pareamento,
// última sequência executada e nonces vistos (anti-replay mesmo após reinício). Gravação atômica, permissão 0600.

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type State struct {
	TenantID         string               `json:"tenant_id,omitempty"`
	Cloud            string               `json:"cloud,omitempty"`
	GatewayID        string               `json:"gateway_id"`
	Secret           string               `json:"secret"`
	NextSecret       string               `json:"next_secret,omitempty"` // rotação em andamento
	CommandPublicKey string               `json:"command_public_key"`
	LastSeq          int64                `json:"last_seq"`
	Nonces           map[string]time.Time `json:"nonces"` // nonce -> expiração do comando
}

type Store struct {
	mu   sync.Mutex
	path string
	S    State
}

func OpenStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	st := &Store{path: filepath.Join(dir, "state.json"), S: State{Nonces: map[string]time.Time{}}}
	b, err := os.ReadFile(st.path)
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &st.S); err != nil {
		return nil, err
	}
	if st.S.Nonces == nil {
		st.S.Nonces = map[string]time.Time{}
	}
	return st, nil
}

// Save grava de forma atômica (arquivo temporário + rename) e restringe a permissão.
func (s *Store) Save() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return writeAtomic(s.path, s.S)
}

func writeAtomic(path string, v any) error {
	b, err := json.MarshalIndent(v, "", " ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// PruneNonces remove nonces de comandos já vencidos há mais de 1 hora (não podem mais ser aceitos de qualquer forma).
func (s *Store) PruneNonces(now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for n, exp := range s.S.Nonces {
		if now.Sub(exp) > time.Hour {
			delete(s.S.Nonces, n)
		}
	}
}
