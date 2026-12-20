package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func newKey(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return pub, priv
}

func signed(t *testing.T, priv ed25519.PrivateKey, gw string, c Command) Command {
	msg, err := Canonical(gw, c)
	if err != nil {
		t.Fatal(err)
	}
	c.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, []byte(msg)))
	return c
}

func store(t *testing.T, pub ed25519.PublicKey) *Store {
	st, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	st.S.GatewayID, st.S.Secret, st.S.CommandPublicKey = "gw-1", "segredo", base64.StdEncoding.EncodeToString(pub)
	return st
}

func cmd(seq int64, nonce string, exp time.Time) Command {
	return Command{ID: "c-" + nonce, DeviceID: "dev-1", Action: "pulse_open", Seq: seq, Nonce: nonce, ExpiresAt: exp.UTC().Format("2006-01-02T15:04:05.000Z"), Simulated: true}
}

func TestAcceptRejectsEverythingButAValidFreshCommand(t *testing.T) {
	pub, priv := newKey(t)
	_, other := newKey(t)
	st := store(t, pub)
	now := time.Now()
	ok := signed(t, priv, "gw-1", cmd(1, "n1", now.Add(30*time.Second)))
	cases := []struct {
		name string
		c    Command
		why  string
	}{
		{"sem assinatura", cmd(1, "n0", now.Add(30*time.Second)), "sem assinatura"},
		{"outra chave", signed(t, other, "gw-1", cmd(1, "n0", now.Add(30*time.Second))), "assinatura inválida"},
		{"outro gateway", signed(t, priv, "gw-2", cmd(1, "n0", now.Add(30*time.Second))), "assinatura inválida"},
		{"adulterado", func() Command { c := ok; c.Action = "read_state"; return c }(), "assinatura inválida"},
		{"vencido", signed(t, priv, "gw-1", cmd(1, "n0", now.Add(-time.Minute))), "vencido"},
	}
	for _, tc := range cases {
		err := Accept(st, tc.c, now, 5*time.Second)
		var rej RejectError
		if !errors.As(err, &rej) || rej.Why != tc.why {
			t.Fatalf("%s: esperado %q, veio %v", tc.name, tc.why, err)
		}
	}
	if err := Accept(st, ok, now, 5*time.Second); err != nil {
		t.Fatalf("comando válido recusado: %v", err)
	}
	if err := Accept(st, ok, now, 5*time.Second); err == nil || err.(RejectError).Why != "nonce repetido" {
		t.Fatalf("replay aceito: %v", err)
	}
	if err := Accept(st, signed(t, priv, "gw-1", cmd(1, "n2", now.Add(30*time.Second))), now, 5*time.Second); err == nil || err.(RejectError).Why != "sequência antiga" {
		t.Fatalf("sequência antiga aceita: %v", err)
	}
	// Reinício: nonce e sequência vieram do disco (gravados antes da execução).
	again, _ := OpenStore(filepath.Dir(st.path))
	if again.S.LastSeq != 1 || again.S.Nonces["n1"].IsZero() {
		t.Fatalf("estado anti-replay não persistiu: %+v", again.S)
	}
}

func TestOutboxPersistsOrderAndDeadLetters(t *testing.T) {
	dir := t.TempDir()
	ob, _ := OpenOutbox(dir)
	ob.MaxTries = 2
	for _, n := range []string{"a", "b"} {
		if err := ob.Push(Result{CommandID: n, Result: "acknowledged", CreatedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	// Transitório: nada sai, ordem preservada, tentativa contada.
	err := ob.Flush(func(Result) error { return errors.New("rede") }, time.Now())
	if err == nil || len(ob.Items) != 2 || ob.Items[0].Attempts != 1 {
		t.Fatalf("transitório: %v %+v", err, ob.Items)
	}
	reloaded, _ := OpenOutbox(dir)
	if len(reloaded.Items) != 2 || reloaded.Items[0].CommandID != "a" {
		t.Fatalf("fila não persistiu: %+v", reloaded.Items)
	}
	// Recusa definitiva (ex.: rejected_unknown) vai para dead, não trava a fila nem para o agente.
	sent := []string{}
	err = ob.Flush(func(r Result) error {
		if r.CommandID == "a" {
			return errPermanent
		}
		sent = append(sent, r.CommandID)
		return nil
	}, time.Now())
	if err != nil || len(ob.Items) != 0 || len(sent) != 1 {
		t.Fatalf("definitivo: %v %+v %v", err, ob.Items, sent)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "dead.jsonl")); len(b) == 0 {
		t.Fatal("dead-letter local vazio")
	}
}

func TestRTSPProbeAndONVIFParsing(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			buf := make([]byte, 512)
			c.Read(buf)
			c.Write([]byte("RTSP/1.0 200 OK\r\nCSeq: 1\r\n\r\n"))
			c.Close()
		}
	}()
	if !ProbeRTSP(ln.Addr().String(), time.Second) {
		t.Fatal("servidor RTSP não detectado")
	}
	if ProbeRTSP("127.0.0.1:1", 300*time.Millisecond) {
		t.Fatal("porta fechada detectada como online")
	}
	xml := `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"><s:Body><d:ProbeMatches><d:ProbeMatch>
<d:XAddrs>http://192.168.10.20/onvif/device_service</d:XAddrs><d:Scopes>onvif://www.onvif.org/hardware/IPC-1 onvif://www.onvif.org/name/FabricanteX</d:Scopes>
</d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>`
	d, err := ParseProbeMatch([]byte(xml))
	if err != nil || d.XAddrs != "http://192.168.10.20/onvif/device_service" || len(d.Scopes) != 2 {
		t.Fatalf("ONVIF: %v %+v", err, d)
	}
	if !Allowed("192.168.10.20", []string{"192.168.10.0/24"}) || Allowed("10.0.0.5", []string{"192.168.10.0/24"}) {
		t.Fatal("filtro de redes autorizadas")
	}
	if _, err := DiscoverONVIF(nil, time.Millisecond, "x"); err == nil {
		t.Fatal("descoberta sem redes autorizadas deveria ser recusada")
	}
}

func TestReportNeverSendsCredentialsOrRealSensor(t *testing.T) {
	devs := []DeviceConfig{{ID: "cam", Name: "Câmera", DeviceType: "camera", Driver: "onvif", Address: "10.0.0.9:554", Username: "admin", Password: "segredo-da-camera", HasSensor: true, Capabilities: []string{"stream"}}}
	r := Report(devs, func(string) bool { return true })
	b, _ := json.Marshal(r)
	for _, bad := range []string{"segredo-da-camera", "admin", "10.0.0.9"} {
		if contains(string(b), bad) {
			t.Fatalf("relatório vazou %q: %s", bad, b)
		}
	}
	if r[0].HasSensor || r[0].State != "online" {
		t.Fatalf("relatório: %+v", r[0])
	}
	if res, _ := Execute(devs, Command{DeviceID: "cam", Action: "pulse_open", Simulated: true}); res != "failed" {
		t.Fatal("driver real não pode executar comando")
	}
}

func contains(s, sub string) bool { return len(sub) > 0 && len(s) >= len(sub) && (s == sub || indexOf(s, sub) >= 0) }
func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

// Nuvem falsa: pareia, entrega comandos assinados (e um sem assinatura), recebe resultados; 401 depois de revogar.
func TestEndToEndAgainstFakeCloud(t *testing.T) {
	pub, priv := newKey(t)
	var mu sync.Mutex
	revoked := false
	results := map[string]Result{}
	delivered := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path != "/api/totem/gateway-pair" && (revoked || r.Header.Get("X-Gateway-Secret") != "s3cr3t") {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/api/totem/gateway-pair":
			json.NewEncoder(w).Encode(map[string]string{"gatewayId": "gw-1", "gatewaySecret": "s3cr3t", "commandPublicKey": base64.StdEncoding.EncodeToString(pub)})
		case "/api/totem/gateway-heartbeat":
			cmds := []Command{}
			if !delivered {
				exp := time.Now().Add(30 * time.Second)
				cmds = append(cmds, signed(t, priv, "gw-1", cmd(1, "aaaa", exp)), cmd(2, "bbbb", exp)) // o segundo sem assinatura
				delivered = true
			}
			json.NewEncoder(w).Encode(HeartbeatResp{GatewayID: "gw-1", Commands: cmds})
		case "/api/totem/gateway-result":
			var res Result
			json.NewDecoder(r.Body).Decode(&res)
			results[res.CommandID] = res
			json.NewEncoder(w).Encode(map[string]string{"status": res.Result})
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	if err := pair(srv.URL, "ABCDEFGH12", dir, ""); err != nil {
		t.Fatal(err)
	}
	if err := pair(srv.URL, "ABCDEFGH12", dir, ""); err == nil {
		t.Fatal("pareamento duplo deveria ser recusado")
	}
	cfg := Config{Cloud: srv.URL, StateDir: dir, HeartbeatSeconds: 1, ClockSkewSeconds: 5,
		Devices: []DeviceConfig{{ID: "dev-1", Name: "Portão (simulado)", DeviceType: "access_point", Driver: "simulator", Capabilities: []string{"pulse_open"}, HasSensor: true}}}
	if code := run(cfg, true, nil); code != 0 {
		t.Fatalf("ciclo: código %d", code)
	}
	mu.Lock()
	if results["c-aaaa"].Result != "physically_confirmed" {
		t.Fatalf("comando assinado: %+v", results["c-aaaa"])
	}
	if results["c-bbbb"].Result != "failed" || results["c-bbbb"].Detail != "recusado pelo gateway: sem assinatura" {
		t.Fatalf("comando sem assinatura: %+v", results["c-bbbb"])
	}
	revoked = true
	mu.Unlock()
	if code := run(cfg, false, nil); code != 3 {
		t.Fatalf("revogado deveria parar com código 3, veio %d", code)
	}
}

// Interoperabilidade: comando assinado pelo código REAL do servidor (api/_lib/command-sign.ts) é aceito pelo agente;
// a mesma assinatura com um campo alterado é recusada.
func TestAcceptsCommandSignedByNodeServer(t *testing.T) {
	var fx struct {
		GatewayID string  `json:"gateway_id"`
		PublicKey string  `json:"public_key"`
		Command   Command `json:"command"`
	}
	b, err := os.ReadFile("testdata/signed_by_node.json")
	if err != nil {
		t.Fatal(err)
	}
	json.Unmarshal(b, &fx)
	st, _ := OpenStore(t.TempDir())
	st.S.GatewayID, st.S.CommandPublicKey = fx.GatewayID, fx.PublicKey
	tampered := fx.Command
	tampered.Seq = 8
	if err := Accept(st, tampered, time.Now(), 5*time.Second); err == nil {
		t.Fatal("comando alterado aceito")
	}
	if err := Accept(st, fx.Command, time.Now(), 5*time.Second); err != nil {
		t.Fatalf("assinatura do servidor recusada: %v", err)
	}
}
