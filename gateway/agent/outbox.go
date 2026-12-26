package main

// Fila persistente de resultados (offline): cada resultado é gravado ANTES do envio e só sai da fila com resposta
// da nuvem. Tamanho e idade limitados; o que passar do limite vai para dead.jsonl (auditoria local), nunca some calado.

import (
	"bufio"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type Result struct {
	CommandID string    `json:"commandId"`
	Seq       int64     `json:"seq"`
	Nonce     string    `json:"nonce"`
	Result    string    `json:"result"`
	Detail    string    `json:"detail,omitempty"`
	Attempts  int       `json:"attempts"`
	CreatedAt time.Time `json:"createdAt"`
}

type Outbox struct {
	mu        sync.Mutex
	dir       string
	Items     []Result
	MaxItems  int
	MaxAge    time.Duration
	MaxTries  int
}

func OpenOutbox(dir string) (*Outbox, error) {
	o := &Outbox{dir: dir, MaxItems: 1000, MaxAge: 24 * time.Hour, MaxTries: 20}
	f, err := os.Open(filepath.Join(dir, "outbox.jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return o, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var r Result
		if json.Unmarshal(sc.Bytes(), &r) == nil {
			o.Items = append(o.Items, r)
		}
	}
	return o, sc.Err()
}

func (o *Outbox) persist() error {
	tmp := filepath.Join(o.dir, "outbox.jsonl.tmp")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	w := bufio.NewWriter(f)
	for _, r := range o.Items {
		b, _ := json.Marshal(r)
		w.Write(append(b, '\n'))
	}
	if err := w.Flush(); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	f.Close()
	return os.Rename(tmp, filepath.Join(o.dir, "outbox.jsonl"))
}

func (o *Outbox) Push(r Result) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if len(o.Items) >= o.MaxItems {
		o.dead(o.Items[0], "fila cheia")
		o.Items = o.Items[1:]
	}
	o.Items = append(o.Items, r)
	return o.persist()
}

func (o *Outbox) dead(r Result, why string) {
	f, err := os.OpenFile(filepath.Join(o.dir, "dead.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	b, _ := json.Marshal(map[string]any{"result": r, "why": why, "at": time.Now().UTC()})
	f.Write(append(b, '\n'))
}

// Flush envia em ordem. send devolve: nil (aceito, sai da fila), errPermanent (recusa definitiva → dead),
// errRevoked (para tudo) ou outro erro (transitório: mantém e tenta depois).
func (o *Outbox) Flush(send func(Result) error, now time.Time) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	keep := o.Items[:0:0]
	var stop error
	for i, r := range o.Items {
		if stop != nil {
			keep = append(keep, o.Items[i:]...)
			break
		}
		if now.Sub(r.CreatedAt) > o.MaxAge || r.Attempts >= o.MaxTries {
			o.dead(r, "limite de idade/tentativas")
			continue
		}
		err := send(r)
		switch {
		case err == nil:
		case errors.Is(err, errPermanent):
			o.dead(r, err.Error())
		case errors.Is(err, errRevoked):
			stop = err
			keep = append(keep, r)
		default:
			r.Attempts++
			keep = append(keep, r)
			stop = err // transitório: preserva a ordem, tenta o resto depois
		}
	}
	o.Items = keep
	if err := o.persist(); err != nil {
		return err
	}
	return stop
}
