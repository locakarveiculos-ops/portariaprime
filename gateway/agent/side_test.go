package main

import (
	"bytes"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

type signer struct {
	key *rsa.PrivateKey
	t   *testing.T
}

func (s signer) token(aud, path string, ttl int64, pp map[string]any, over map[string]any) string {
	now := time.Now().Unix()
	pp["path"] = path
	claims := map[string]any{"iss": "portaria-prime", "aud": aud, "sub": "u", "jti": newID(), "iat": now, "exp": now + ttl, "pp": pp}
	for k, v := range over {
		claims[k] = v
	}
	part := func(v any) string { b, _ := json.Marshal(v); return base64.RawURLEncoding.EncodeToString(b) }
	data := part(map[string]string{"typ": "JWT", "alg": "RS256", "kid": "prime-media-v1"}) + "." + part(claims)
	sum := sha256.Sum256([]byte(data))
	sig, e := rsa.SignPKCS1v15(rand.Reader, s.key, crypto.SHA256, sum[:])
	if e != nil {
		s.t.Fatal(e)
	}
	return "Bearer " + data + "." + base64.RawURLEncoding.EncodeToString(sig)
}
func labRelay(t *testing.T) (*relay, signer, string) {
	key, e := rsa.GenerateKey(rand.Reader, 2048)
	if e != nil {
		t.Fatal(e)
	}
	st, cam := fixtureState(), fixtureCam()
	id := st.TenantID + "/" + cam.ID
	return &relay{cloud: st.Cloud, paths: map[string]json.RawMessage{"prime/" + id: nil}, keys: &publicCache{key: &key.PublicKey, until: time.Now().Add(time.Hour)}}, signer{key, t}, id
}
func hit(h http.Handler, method, path, token string, head map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, nil)
	if token != "" {
		r.Header.Set("Authorization", token)
	}
	for k, v := range head {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestPP20ArquivoPorTrecho(t *testing.T) {
	p, s, id := labRelay(t)
	dir := t.TempDir()
	dev := strings.Split(id, "/")[1]
	os.MkdirAll(filepath.Join(dir, dev), 0o700)
	for _, n := range []string{"20270105T120000Z_60.mp4", "20270105T120100Z_60.mp4", "20270105T120500Z_60.mp4", "20270105T130000Z_999.mp4", "segredo.txt"} {
		os.WriteFile(filepath.Join(dir, dev, n), []byte("vídeo "+n), 0o600)
	}
	if r := ranges(scanArchive(dir, dev)); len(r) != 2 || r[0].Until != "2027-01-05T12:02:00Z" || r[1].From != "2027-01-05T12:05:00Z" {
		t.Fatalf("lacuna não aparece: %+v", r)
	}
	claim := func(mode string) map[string]any {
		return map[string]any{"from": "2027-01-05T12:00:30Z", "until": "2027-01-05T12:01:30Z", "mode": mode, "code": "EV12/../x"}
	}
	base := "/archive/" + id + "/"
	view := s.token("prime-archive", id, 60, claim("archive"), nil)
	if w := hit(p, "GET", base+"index.json", view, nil); w.Code != 501 {
		t.Fatal("sem pasta homologada deveria declarar incompatibilidade", w.Code)
	}
	p.archive = dir
	w := hit(p, "GET", base+"index.json", view, nil)
	if w.Code != 200 || strings.Count(w.Body.String(), "\"name\"") != 2 || strings.Contains(w.Body.String(), "120500") {
		t.Fatal("índice fora do trecho", w.Code, w.Body.String())
	}
	if w = hit(p, "GET", base+"20270105T120000Z_60.mp4", view, map[string]string{"Range": "bytes=0-3"}); w.Code != 206 || w.Header().Get("Content-Disposition") != "" {
		t.Fatal("reprodução com avanço", w.Code)
	}
	for name, want := range map[string]int{"20270105T120500Z_60.mp4": 403, "20270105T130000Z_999.mp4": 403, "segredo.txt": 403, "..%2f..%2fconfig.json": 403} {
		if w = hit(p, "GET", base+name, view, nil); w.Code != want && w.Code != 401 {
			t.Errorf("%s abriu com %d", name, w.Code)
		}
	}
	ex := hit(p, "GET", base+"20270105T120000Z_60.mp4", s.token("prime-archive", id, 60, claim("export"), nil), nil)
	if ex.Code != 200 || ex.Header().Get("Content-Disposition") != `attachment; filename="EV12x_20270105T120000Z_60.mp4"` {
		t.Fatal("exportação", ex.Code, ex.Header())
	}
	other := strings.Split(id, "/")[0] + "/44444444-4444-4444-8444-444444444444"
	bad := map[string]string{
		"público de vídeo ao vivo": s.token("prime-video", id, 60, claim("archive"), nil), "outro canal": s.token("prime-archive", other, 60, claim("archive"), nil),
		"validade maior": s.token("prime-archive", id, 61, claim("archive"), nil), "vencido": s.token("prime-archive", id, 60, claim("archive"), map[string]any{"iat": 1, "exp": 40}), "modo inventado": s.token("prime-archive", id, 60, claim("tudo"), nil),
		"trecho longo": s.token("prime-archive", id, 60, map[string]any{"from": "2027-01-05T00:00:00Z", "until": "2027-01-05T12:00:00Z", "mode": "archive"}, nil),
	}
	for k, tok := range bad {
		if w = hit(p, "GET", base+"index.json", tok, nil); w.Code != 401 {
			t.Errorf("%s aceito: %d", k, w.Code)
		}
	}
	if w = hit(p, "GET", "/archive/"+other+"/index.json", s.token("prime-archive", other, 60, claim("archive"), nil), nil); w.Code != 403 {
		t.Error("canal não configurado", w.Code)
	}
	if w = hit(p, "GET", "/prime/"+id+"/index.m3u8", view, nil); w.Code != 401 {
		t.Error("ticket de arquivo abriu o ao vivo", w.Code)
	}
}

func TestPP22MotorComHomemMorto(t *testing.T) {
	p, s, id := labRelay(t)
	st, cam := fixtureState(), fixtureCam()
	cam.Video.AllowPTZ = true
	g := newPTZGuard(Config{Devices: []DeviceConfig{cam}}, st)
	g.born--
	g.dead = 80 * time.Millisecond
	var mu sync.Mutex
	var moves []string
	g.move = func(_ DeviceConfig, m string) error {
		mu.Lock()
		defer mu.Unlock()
		moves = append(moves, m)
		return nil
	}
	got := func() string { mu.Lock(); defer mu.Unlock(); return strings.Join(moves, ",") }
	p.motors = g
	lease := "55555555-5555-4555-8555-555555555555"
	step := func(seq int, move string, ttl int64, over map[string]any) int {
		return hit(p, "POST", "/ptz/"+id, s.token("prime-ptz", id, ttl, map[string]any{"lease": lease, "seq": seq, "move": move}, over), nil).Code
	}
	if c := step(1, "left", 5, nil); c != 204 {
		t.Fatal("passo", c)
	}
	if c := step(1, "left", 5, nil); c != 409 {
		t.Fatal("passo repetido", c)
	}
	time.Sleep(200 * time.Millisecond)
	if got() != "left,stop" {
		t.Fatal("homem-morto não parou:", got())
	}
	if c := step(3, "right", 5, nil); c != 204 {
		t.Fatal(c)
	}
	if c := step(4, "stop", 5, nil); c != 204 {
		t.Fatal(c)
	}
	time.Sleep(200 * time.Millisecond)
	if got() != "left,stop,right,stop" {
		t.Fatal("parada duplicada:", got())
	}
	if c := step(2, "up", 5, nil); c != 409 {
		t.Fatal("fora de ordem", c)
	}
	if c := step(9, "up", 60, nil); c != 401 {
		t.Fatal("validade longa", c)
	}
	if c := step(9, "up", 5, map[string]any{"iat": 1, "exp": 5}); c != 401 {
		t.Fatal("vencido", c)
	}
	if c := hit(p, "POST", "/ptz/"+id, s.token("prime-video", id, 5, map[string]any{}, nil), nil).Code; c != 401 {
		t.Fatal("ticket de vídeo moveu a câmera", c)
	}
	g.born += 60
	if c := step(10, "up", 5, nil); c != 409 {
		t.Fatal("ticket anterior ao processo", c)
	}
	p.motors = newPTZGuard(Config{Devices: []DeviceConfig{fixtureCam()}}, st)
	if c := step(11, "up", 5, nil); c != 501 {
		t.Fatal("câmera sem habilitação local", c)
	}
}

func TestPP25DiscadorSIP(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	dir := t.TempDir()
	st, _ := OpenStore(dir)
	st.S.GatewayID, st.S.CommandPublicKey = "g1", base64.StdEncoding.EncodeToString(pub)
	mk := func(prefix, target, nonce string, exp time.Time) Dial {
		e := exp.UTC().Format("2006-01-02T15:04:05.000Z")
		d := Dial{ID: "d1", Target: target, Nonce: nonce, ExpiresAt: e}
		d.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, []byte(strings.Join([]string{prefix, "g1", d.ID, d.Target, d.Nonce, e}, "\n"))))
		return d
	}
	soon := time.Now().Add(time.Minute)
	ok := mk("pp-dial-v1", "101", "n1", soon)
	if e := acceptDial(st, ok, time.Now()); e != nil {
		t.Fatal(e)
	}
	st, _ = OpenStore(dir) // reinício
	for name, d := range map[string]Dial{"repetido após reinício": ok, "vencido": mk("pp-dial-v1", "101", "n2", time.Now().Add(-time.Second)), "assinado como comando": mk("pp-cmd-v1", "101", "n3", soon), "destino com texto": mk("pp-dial-v1", "101;rm", "n4", soon)} {
		if acceptDial(st, d, time.Now()) == nil {
			t.Errorf("%s aceito", name)
		}
	}
	var polls, posts int
	state := "Busy"
	ari := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if u, p, _ := r.BasicAuth(); u != "lab" || p != "senha" {
			w.WriteHeader(401)
			return
		}
		if r.Method == "POST" {
			posts++
			b, _ := io.ReadAll(r.Body)
			if !bytes.Contains(b, []byte(`"endpoint":"PJSIP/101"`)) {
				t.Error("destino", string(b))
			}
			io.WriteString(w, `{"id":"c1","state":"Down"}`)
			return
		}
		polls++
		if polls < 2 {
			io.WriteString(w, `{"id":"c1","state":"Ringing"}`)
			return
		}
		if state == "" {
			w.WriteHeader(404)
			return
		}
		io.WriteString(w, `{"id":"c1","state":"`+state+`"}`)
	}))
	defer ari.Close()
	cfg := SIPConfig{Provider: "ari", Base: ari.URL, Username: "lab", Password: "senha"}
	for s, want := range map[string]string{"Busy": "ocupada", "Up": "atendida", "": "sem_resposta"} {
		state, polls = s, 0
		if got, _ := dial(cfg, ok, ari.Client(), time.Second, time.Millisecond); got != want {
			t.Errorf("%q: %s", s, got)
		}
	}
	if posts != 3 {
		t.Error("discagem repetida", posts)
	}
	cfg.Password = "errada"
	if got, d := dial(cfg, ok, ari.Client(), time.Second, time.Millisecond); got != "falhou" || strings.Contains(d, "errada") {
		t.Error(got, d)
	}
	ari.Close()
	if got, _ := dial(cfg, ok, http.DefaultClient, time.Second, time.Millisecond); got != "falhou" {
		t.Error("central fora do ar", got)
	}
	if got, _ := dial(SIPConfig{}, ok, nil, 0, 0); got != "falhou" {
		t.Error("sem central")
	}
}

func TestPP18FonteTelemetriaEEventos(t *testing.T) {
	d := fixtureCam()
	ref := sourceRef("g", d)
	d.Password = "outra"
	if sourceRef("g", d) != ref {
		t.Error("trocar a senha não é trocar a fonte")
	}
	d.Video.Channel = 2
	if sourceRef("g", d) == ref || len(ref) != 64 || strings.Contains(ref, "192") {
		t.Error("remapeamento precisa mudar a referência")
	}
	dir := t.TempDir()
	st, _ := OpenStore(dir)
	st.S.GatewayID = "g"
	s := newSide(Config{StateDir: dir, Devices: []DeviceConfig{fixtureCam()}}, st)
	s.powerFS = filepath.Join(dir, "ausente")
	now := time.Now()
	x := s.telemetry(func(string) bool { return false }, now)[0]
	if x.DecodedAt != "" || x.Power != "" || *x.RTSP || x.LatencyMS != nil || x.Storage != nil {
		t.Errorf("métrica sem fonte virou valor: %+v", x)
	}
	id := fixtureCam().ID
	s.noteFrame(id, 0xf0, now)
	s.noteFrame(id, 0xf1, now.Add(3*time.Minute))
	if x = s.telemetry(func(string) bool { return true }, now)[0]; x.FrozenSince == "" || x.DecodedAt == "" {
		t.Error("imagem congelada não sinalizada")
	}
	s.noteFrame(id, 0xffff00, now.Add(4*time.Minute))
	if x = s.telemetry(func(string) bool { return true }, now)[0]; x.FrozenSince != "" {
		t.Error("imagem voltou e continuou congelada")
	}
	ps := filepath.Join(dir, "ps")
	for f, v := range map[string]string{"AC/type": "Mains", "AC/online": "0", "BAT/type": "Battery", "BAT/capacity": "41"} {
		os.MkdirAll(filepath.Dir(filepath.Join(ps, f)), 0o700)
		os.WriteFile(filepath.Join(ps, f), []byte(v+"\n"), 0o600)
	}
	if p, b := readPower(ps); p != "bateria" || b == nil || *b != 41 {
		t.Error("energia", p, b)
	}
	os.MkdirAll(filepath.Join(dir, "events"), 0o700)
	ev := func(n, body string) { os.WriteFile(filepath.Join(dir, "events", n), []byte(body), 0o600) }
	ev("1.json", `{"event_id":"evt-1","device_id":"`+id+`","kind":"posicao","position":"aberto","at":"2027-01-05T12:00:00Z"}`)
	ev("2.json", `{"quebrado`)
	fail := true
	var sent int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var q SyncReq
		json.NewDecoder(r.Body).Decode(&q)
		if fail {
			w.WriteHeader(503)
			return
		}
		sent += len(q.Events)
		io.WriteString(w, `{"suspended":false,"dials":[]}`)
	}))
	defer srv.Close()
	c := &Cloud{Base: srv.URL, HTTP: srv.Client(), Secret: "x"}
	no := func(string) bool { return false }
	if s.sync(c, no) == nil {
		t.Fatal("falha de rede precisa aparecer")
	}
	fail = false
	if e := s.sync(c, no); e != nil || sent != 1 {
		t.Fatal("evento preservado na queda", e, sent)
	}
	if e := s.sync(c, no); e != nil || sent != 1 {
		t.Fatal("evento reenviado", e, sent)
	}
	if _, e := os.Stat(filepath.Join(dir, "events", "2.json.invalido")); e != nil {
		t.Error("evento inválido sumiu sem registro")
	}
}

func TestPP18RotacaoInterrompida(t *testing.T) {
	dir := t.TempDir()
	st, _ := OpenStore(dir)
	st.S.Secret, st.S.GatewayID = "antigo", "g"
	st.Save()
	valid, drop := "antigo", true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Gateway-Secret") != valid {
			w.WriteHeader(401)
			return
		}
		if strings.HasSuffix(r.URL.Path, "gateway-rotate") {
			var v struct{ NewHash string }
			json.NewDecoder(r.Body).Decode(&v)
			s2, _ := OpenStore(dir)
			sum := sha256.Sum256([]byte(s2.S.NextSecret))
			if v.NewHash != hex.EncodeToString(sum[:]) || strings.Contains(v.NewHash, s2.S.NextSecret) {
				t.Error("hash divergente")
			}
			valid = s2.S.NextSecret
			if drop { // nuvem aceitou, resposta se perdeu
				w.WriteHeader(502)
				return
			}
		}
		io.WriteString(w, `{"gatewayId":"g"}`)
	}))
	defer srv.Close()
	cfg := Config{Cloud: srv.URL, StateDir: dir}
	if rotate(cfg, st) == nil {
		t.Fatal("deveria falhar na primeira")
	}
	drop = false
	st, _ = OpenStore(dir)
	if e := rotate(cfg, st); e != nil {
		t.Fatal("retomada", e)
	}
	st, _ = OpenStore(dir)
	if st.S.Secret != valid || st.S.NextSecret != "" || st.S.Secret == "antigo" {
		t.Error("credencial não efetivada")
	}
}

func TestPP18AssistenteLocal(t *testing.T) {
	dir := t.TempDir()
	os.Chmod(dir, 0o700)
	path := filepath.Join(dir, "config.json")
	b, _ := json.Marshal(Config{StateDir: filepath.Join(dir, "estado")})
	os.WriteFile(path, b, 0o600)
	id, st := fixtureState().GatewayID, fixtureState().TenantID
	cloud := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if !bytes.Contains(b, []byte("ABCDEFGH12")) {
			w.WriteHeader(400)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"gatewayId": id, "tenantId": st, "gatewaySecret": strings.Repeat("ab", 32), "commandPublicKey": "x"})
	}))
	defer cloud.Close()
	a := &assistant{path: path, token: "chave", origin: "http://127.0.0.1:18890", probe: func(string) bool { return true }, look: func(d DeviceConfig) (inventory, error) { return inventory{Model: "M1"}, nil }}
	call := func(p, body, key, host, origin string) (int, string) {
		r := httptest.NewRequest("POST", p, strings.NewReader(body))
		if p == "/state" {
			r = httptest.NewRequest("GET", p, nil)
		}
		r.Host = host
		r.Header.Set("X-Local-Key", key)
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	const h = "127.0.0.1:18890"
	if c, _ := call("/state", "", "errada", h, ""); c != 401 {
		t.Fatal("sem chave", c)
	}
	if c, _ := call("/state", "", "chave", "malicioso.invalid", ""); c != 403 {
		t.Fatal("outro host", c)
	}
	if c, _ := call("/pair", "{}", "chave", h, "https://malicioso.invalid"); c != 401 {
		t.Fatal("outra origem", c)
	}
	if c, b := call("/pair", `{"cloud":"`+cloud.URL+`","code":"ABCDEFGH12","networks":"8.8.8.0/24"}`, "chave", h, ""); c != 422 {
		t.Fatal("rede pública", c, b)
	}
	if c, b := call("/pair", `{"cloud":"`+cloud.URL+`","code":"ABCDEFGH12","networks":"192.168.10.0/24"}`, "chave", h, a.origin); c != 200 {
		t.Fatal("pareamento", c, b)
	}
	if c, b := call("/inspect", `{"address":"10.0.0.5:80","mode":"onvif"}`, "chave", h, ""); c != 422 || !strings.Contains(b, "autorizada") {
		t.Fatal("inspeção fora da rede", c, b)
	}
	if runtime.GOOS == "windows" {
		t.Skip("gravação de canais exige permissão 0600 (executado no Linux)")
	}
	cam := func(extra string) string {
		return `{"name":"Portão","driver":"rtsp","mode":"rtsp","vendor":"V","model":"M","firmware":"1","address":"192.168.10.11:554","path":"/a","username":"u","password":"segredo-local"` + extra + `}`
	}
	c, body := call("/channel", cam(""), "chave", h, "")
	if c != 200 {
		t.Fatal("canal", c, body)
	}
	_, state := call("/state", "", "chave", h, "")
	var v struct{ Channels []channelView }
	json.Unmarshal([]byte(state), &v)
	if len(v.Channels) != 1 || !uuidRE.MatchString(v.Channels[0].ID) || strings.Contains(state, "segredo-local") || !v.Channels[0].HasPassword {
		t.Fatal("estado", state)
	}
	first := v.Channels[0].ID
	if c, body = call("/channel", `{"id":"`+first+`","name":"Portão 2","driver":"rtsp","mode":"rtsp","vendor":"V","model":"M","firmware":"1","address":"192.168.10.11:554","path":"/b"}`, "chave", h, ""); c != 200 {
		t.Fatal("edição", c, body)
	}
	cfg, _ := loadConfig(path)
	if len(cfg.Devices) != 1 || cfg.Devices[0].ID != first || cfg.Devices[0].Password != "segredo-local" || cfg.Devices[0].Video.Path != "/b" {
		t.Fatal("identificador ou senha perdidos na edição")
	}
	if c, _ = call("/channel", cam(`,"channel":0`), "chave", h, ""); c != 200 {
		t.Fatal("segundo canal", c)
	}
	cfg, _ = loadConfig(path)
	if cfg.Devices[1].ID == first {
		t.Fatal("identificador repetido")
	}
	if c, _ = call("/channel", strings.Replace(cam(""), "192.168.10.11", "172.16.0.9", 1), "chave", h, ""); c != 422 {
		t.Fatal("canal fora da rede", c)
	}
	if after, _ := loadConfig(path); len(after.Devices) != 2 {
		t.Fatal("configuração inválida substituiu a boa")
	}
	if _, e := os.Stat(path + ".anterior"); e != nil {
		t.Error("versão anterior não guardada")
	}
	stt, _ := OpenStore(cfg.StateDir)
	if stt.S.GatewayID != id {
		t.Error("vínculo perdido ao editar")
	}
}

// Mesma assinatura produzida por api/_lib/command-sign.ts (chave descartável, só para este arquivo de teste).
func TestPP25AssinaturaDaNuvem(t *testing.T) {
	b, e := os.ReadFile("testdata/dial_by_node.json")
	var v struct {
		GatewayID string `json:"gateway_id"`
		PublicKey string `json:"public_key"`
		Dial      Dial   `json:"dial"`
	}
	if e != nil || json.Unmarshal(b, &v) != nil {
		t.Fatal("arquivo de referência")
	}
	st, _ := OpenStore(t.TempDir())
	st.S.GatewayID, st.S.CommandPublicKey = v.GatewayID, v.PublicKey
	bad := v.Dial
	bad.Target = "102"
	if acceptDial(st, bad, time.Now()) == nil {
		t.Error("destino trocado foi aceito")
	}
	if e := acceptDial(st, v.Dial, time.Now()); e != nil {
		t.Fatal(e)
	}
}

// Índice de gravação muito picotado não pode calar o gateway: vai em partes, só com o trecho recente, e 413 aparece como falha.
func TestPP20PP18IndiceLongoEmPartes(t *testing.T) {
	dir := t.TempDir()
	st, _ := OpenStore(dir)
	st.S.GatewayID = "g"
	cfg := Config{StateDir: dir, ArchiveDir: filepath.Join(dir, "arquivo")}
	base := time.Date(2027, 1, 5, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 9; i++ {
		d := fixtureCam()
		d.ID = "1111111" + string(rune('1'+i)) + d.ID[8:]
		cfg.Devices = append(cfg.Devices, d)
		os.MkdirAll(filepath.Join(cfg.ArchiveDir, d.ID), 0o700)
		for k := 0; k < 620; k++ {
			os.WriteFile(filepath.Join(cfg.ArchiveDir, d.ID, base.Add(time.Duration(k)*time.Minute).Format("20060102T150405Z")+"_10.mp4"), []byte("x"), 0o600)
		}
	}
	s := newSide(cfg, st)
	sent, status, last := []int{}, 200, ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var q SyncReq
		json.Unmarshal(b, &q)
		sent = append(sent, len(b))
		for _, x := range q.Telemetry {
			if len(x.Archive) != maxRanges {
				t.Errorf("trechos por canal: %d", len(x.Archive))
			}
			last = x.Archive[len(x.Archive)-1].From
		}
		w.WriteHeader(status)
		io.WriteString(w, `{"suspended":false,"dials":[]}`)
	}))
	defer srv.Close()
	c, no := &Cloud{Base: srv.URL, HTTP: srv.Client(), Secret: "x"}, func(string) bool { return false }
	if e := s.sync(c, no); e != nil || len(sent) < 2 {
		t.Fatal("deveria enviar em partes", e, len(sent))
	}
	for _, n := range sent {
		if n > 256<<10 {
			t.Error("envio acima do limite da nuvem", n)
		}
	}
	if last != base.Add(619*time.Minute).Format(time.RFC3339) {
		t.Error("perdeu o trecho mais recente", last)
	}
	status = 413
	if s.sync(c, no) == nil {
		t.Error("413 não pode ser confundido com nuvem antiga")
	}
	status = 404
	if s.sync(c, no) != nil {
		t.Error("nuvem antiga segue só com o heartbeat")
	}
}

func TestPP18RotacaoComServicoLigado(t *testing.T) {
	dir := t.TempDir()
	st, _ := OpenStore(dir)
	st.S.Secret, st.S.GatewayID = "antigo", "g"
	st.Save()
	servico, _ := OpenStore(dir) // processo que já estava rodando
	st.S.Secret = "novo"
	st.Save()
	servico.S.LastSeq = 9
	if e := servico.Save(); e != nil {
		t.Fatal(e)
	}
	fim, _ := OpenStore(dir)
	if fim.S.Secret != "novo" || fim.S.LastSeq != 9 {
		t.Error("o serviço em execução desfez a troca", fim.S.Secret, fim.S.LastSeq)
	}
}

// Mosaico usa o subfluxo; o detalhe é outro caminho, com ticket próprio, e entra na avaliação do canal.
func TestPP22FluxoDeDetalhe(t *testing.T) {
	d := fixtureCam()
	d.Video = &VideoConfig{Mode: "intelbras", Channel: 1, Subtype: 1, Detail: &VideoConfig{Mode: "intelbras", Channel: 1, Subtype: 0}}
	st := State{TenantID: "22222222-2222-4222-8222-222222222222", Cloud: "https://prime.invalid", Secret: "x", GatewayID: "33333333-3333-4333-8333-333333333333"}
	m, e := mediaConfig(Config{Cloud: st.Cloud, Devices: []DeviceConfig{d}}, st, 18888)
	if e != nil {
		t.Fatal(e)
	}
	p := m["paths"].(map[string]any)
	id := "prime/" + st.TenantID + "/" + d.ID
	low, hd := p[id].(map[string]any)["source"].(string), p[id+"/hd"].(map[string]any)["source"].(string)
	if len(p) != 2 || !strings.Contains(low, "subtype=1") || !strings.Contains(hd, "subtype=0") {
		t.Error("caminhos", len(p))
	}
	semDetalhe := d
	semDetalhe.Video = &VideoConfig{Mode: "intelbras", Channel: 1, Subtype: 1}
	if sourceRef("g", d) == sourceRef("g", semDetalhe) {
		t.Error("incluir outro fluxo exige nova avaliação do canal")
	}
	d.Video.Detail = &VideoConfig{Mode: "intelbras", Channel: 2, Subtype: 0}
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	os.WriteFile(path, []byte("{}"), 0o600)
	c := Config{Devices: []DeviceConfig{d}}
	c.Discovery.AllowedCIDRs = []string{"192.168.0.0/16", "10.0.0.0/8", "127.0.0.0/8"}
	if validateInventory(&c, path) == nil {
		t.Error("detalhe de outro canal precisa ser recusado")
	}
}

// O leitor precisa abrir com o fluxo de detalhe na configuração, e recusar caminho que o inventário não declara.
func TestPP22ReaderAcceptsDetailPath(t *testing.T) {
	const id, other = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
	st := State{TenantID: "33333333-3333-4333-8333-333333333333"}
	base := "prime/" + st.TenantID + "/"
	c := Config{Devices: []DeviceConfig{
		{ID: id, Video: &VideoConfig{Mode: "rtsp", Path: "/a", Detail: &VideoConfig{Mode: "rtsp", Path: "/b"}}},
		{ID: other, Video: &VideoConfig{Mode: "rtsp", Path: "/c"}},
	}}
	paths := func(names ...string) map[string]json.RawMessage {
		m := map[string]json.RawMessage{}
		for _, n := range names {
			m[base+n] = nil
		}
		return m
	}
	got, e := mediaPaths(c, st, paths(id, id+"/hd", other))
	if e != nil || len(got) != 3 {
		t.Fatal("o detalhe declarado deveria ser aceito", got, e)
	}
	for _, bad := range []map[string]json.RawMessage{paths(), paths(id, other+"/hd"), paths(id, "44444444-4444-4444-8444-444444444444"), paths(id, id+"/hd/x")} {
		if _, e := mediaPaths(c, st, bad); e == nil {
			t.Fatal("caminho fora do inventário aceito", bad)
		}
	}
}
