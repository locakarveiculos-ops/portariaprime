package main

// Chamada para ramal interno pela central SIP do condomínio (telefone fixo como contingência do interfone). O pedido vem
// assinado pela nuvem com texto próprio ("pp-dial-v1"): comando de acesso não vira chamada, nem o contrário.
// Cliente real: Asterisk REST Interface (ARI), documentado. Qualquer outra central fica "não suportada".
import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type SIPConfig struct {
	Provider string `json:"provider,omitempty"` // "" (desligado) | simulator | ari
	Base     string `json:"base,omitempty"`     // http://127.0.0.1:8088
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"` // local; nunca reportado
	Tech     string `json:"tech,omitempty"`     // PJSIP
	Context  string `json:"context,omitempty"`
	Caller   string `json:"caller,omitempty"`
}
type Dial struct {
	ID        string `json:"id"`
	Target    string `json:"target"`
	Nonce     string `json:"nonce"`
	ExpiresAt string `json:"expires_at"`
	Simulated bool   `json:"simulated"`
	Signature string `json:"signature"`
}
type DialResult struct {
	Nonce  string `json:"nonce"`
	State  string `json:"state"`
	Detail string `json:"detail,omitempty"`
}

var extensionRE = regexp.MustCompile(`^[0-9*#+]{2,20}$`)

func acceptDial(st *Store, d Dial, now time.Time) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	exp, e := time.Parse(time.RFC3339Nano, d.ExpiresAt)
	pub, e2 := base64.StdEncoding.DecodeString(st.S.CommandPublicKey)
	sig, e3 := base64.StdEncoding.DecodeString(d.Signature)
	if e != nil || e2 != nil || e3 != nil || len(pub) != ed25519.PublicKeySize || !extensionRE.MatchString(d.Target) {
		return RejectError{"pedido malformado"}
	}
	msg := strings.Join([]string{"pp-dial-v1", st.S.GatewayID, d.ID, d.Target, d.Nonce, exp.UTC().Format("2006-01-02T15:04:05.000Z")}, "\n")
	if !ed25519.Verify(ed25519.PublicKey(pub), []byte(msg), sig) {
		return RejectError{"assinatura inválida"}
	}
	if now.After(exp) {
		return RejectError{"vencido"}
	}
	if _, seen := st.S.Nonces[d.Nonce]; seen {
		return RejectError{"repetido"}
	}
	st.S.Nonces[d.Nonce] = exp
	return writeAtomic(st.path, st.S)
}

// dial tenta uma única vez e acompanha até atender, ocupar ou esgotar o tempo. Nunca disca de novo sozinho.
func dial(cfg SIPConfig, d Dial, client *http.Client, wait, step time.Duration) (string, string) {
	switch cfg.Provider {
	case "simulator":
		return "chamando", "simulador: ramal tocando"
	case "ari":
	default:
		return "falhou", "central telefônica não configurada neste gateway"
	}
	b, e := url.Parse(cfg.Base)
	if e != nil || (b.Hostname() != "127.0.0.1" && b.Hostname() != "localhost" && b.Scheme != "https") {
		return "falhou", "endereço da central inválido"
	}
	call := func(method, path string, body any) (int, []byte, error) {
		var r io.Reader
		if body != nil {
			x, _ := json.Marshal(body)
			r = bytes.NewReader(x)
		}
		req, e := http.NewRequest(method, strings.TrimRight(cfg.Base, "/")+"/ari/channels"+path, r)
		if e != nil {
			return 0, nil, e
		}
		req.SetBasicAuth(cfg.Username, cfg.Password)
		req.Header.Set("Content-Type", "application/json")
		res, e := client.Do(req)
		if e != nil {
			return 0, nil, e
		}
		defer res.Body.Close()
		data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<16))
		return res.StatusCode, data, nil
	}
	tech := cfg.Tech
	if tech == "" {
		tech = "PJSIP"
	}
	code, data, e := call("POST", "", map[string]any{"endpoint": tech + "/" + d.Target, "extension": d.Target, "context": cfg.Context, "priority": 1, "callerId": cfg.Caller, "timeout": int(wait / time.Second)})
	if e != nil {
		return "falhou", "central sem resposta"
	}
	var ch struct{ ID, State string }
	if code != 200 || json.Unmarshal(data, &ch) != nil || ch.ID == "" {
		return "falhou", fmt.Sprintf("central recusou (HTTP %d)", code)
	}
	for end := time.Now().Add(wait); time.Now().Before(end); time.Sleep(step) {
		code, data, e = call("GET", "/"+url.PathEscape(ch.ID), nil)
		if e != nil {
			continue
		}
		if code == 404 {
			return "sem_resposta", "ramal não atendeu"
		}
		if json.Unmarshal(data, &ch) == nil {
			switch ch.State {
			case "Up":
				return "atendida", "ramal atendeu"
			case "Busy":
				return "ocupada", "ramal ocupado"
			}
		}
	}
	call("DELETE", "/"+url.PathEscape(ch.ID), nil)
	return "sem_resposta", "tempo de toque encerrado"
}
