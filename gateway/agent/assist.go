package main

// Assistente técnico local: página em 127.0.0.1 com chave de uso único na URL. Pareia, inspeciona ONVIF só em endereço
// já informado e autorizado, mapeia cada canal a um UUID próprio e grava o arquivo local 0600. Senha nunca volta à tela.
import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed assist.html
var assistPage []byte

type assistant struct {
	mu     sync.Mutex
	path   string
	token  string
	origin string
	probe  func(string) bool
	look   func(DeviceConfig) (inventory, error)
}

func newUUID() string {
	b := make([]byte, 16)
	rand.Read(b)
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	h := hex.EncodeToString(b)
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}
func rawConfig(path string) (Config, error) {
	var c Config
	b, e := os.ReadFile(path)
	if errors.Is(e, os.ErrNotExist) {
		return Config{StateDir: "/var/lib/pp-gateway", Devices: []DeviceConfig{}}, nil
	}
	if e != nil {
		return c, e
	}
	return c, json.Unmarshal(b, &c)
}

// saveConfig valida o conjunto inteiro num arquivo temporário antes de trocar; a versão anterior fica em .anterior.
func saveConfig(path string, c Config) error {
	tmp := path + ".novo"
	b, _ := json.MarshalIndent(c, "", "  ")
	if e := os.WriteFile(tmp, b, 0o600); e != nil {
		return errors.New("não foi possível gravar a configuração")
	}
	defer os.Remove(tmp)
	if _, e := loadConfig(tmp); e != nil {
		return e
	}
	if old, e := os.ReadFile(path); e == nil {
		if e := os.WriteFile(path+".anterior", old, 0o600); e != nil {
			return errors.New("não foi possível guardar a versão anterior")
		}
	}
	return os.Rename(tmp, path)
}

type channelView struct {
	ID, Name, Driver, Vendor, Model, Firmware, Address, Mode, Profile, Path string
	Channel, Subtype                                                        int
	Ptz, Online, HasPassword                                                bool
}

func (a *assistant) state() map[string]any {
	c, e := rawConfig(a.path)
	st, e2 := OpenStore(c.StateDir)
	out := map[string]any{"cloud": c.Cloud, "networks": c.Discovery.AllowedCIDRs, "paired": e2 == nil && st.S.Secret != "", "error": ""}
	if e != nil {
		out["error"] = "configuração ilegível"
	}
	if e2 == nil {
		out["gateway"] = st.S.GatewayID
	}
	list := []channelView{}
	cache := map[string]bool{}
	for _, d := range c.Devices {
		if d.Video == nil {
			continue
		}
		if _, ok := cache[d.Address]; !ok {
			cache[d.Address] = a.probe(d.Address)
		}
		list = append(list, channelView{d.ID, d.Name, d.Driver, d.Vendor, d.Model, d.Firmware, d.Address, d.Video.Mode, d.Video.Profile, d.Video.Path, d.Video.Channel, d.Video.Subtype, d.Video.AllowPTZ, cache[d.Address], d.Password != ""})
	}
	out["channels"] = list
	return out
}

type channelForm struct {
	ID, Name, Driver, Vendor, Model, Firmware, Address, Username, Password, Mode, Profile, Path, Service string
	Channel, Subtype                                                                                     int
	Remove, Ptz                                                                                          bool
}

func (f channelForm) device(old *DeviceConfig) DeviceConfig {
	d := DeviceConfig{ID: f.ID, Name: strings.TrimSpace(f.Name), DeviceType: "camera", Driver: f.Driver, Capabilities: []string{"stream"}, Address: strings.TrimSpace(f.Address), Vendor: f.Vendor, Model: f.Model, Firmware: f.Firmware, Username: f.Username, Password: f.Password,
		Video: &VideoConfig{Mode: f.Mode, Channel: f.Channel, Subtype: f.Subtype, Path: f.Path, Profile: f.Profile, Service: f.Service, AllowPTZ: f.Ptz}}
	if old != nil && f.Password == "" && old.Address == d.Address && (f.Username == "" || f.Username == old.Username) {
		d.Username, d.Password = old.Username, old.Password // editar sem redigitar a senha, só no mesmo equipamento
	}
	return d
}

func (a *assistant) action(name string, body []byte) (any, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	c, e := rawConfig(a.path)
	if e != nil {
		return nil, errors.New("configuração ilegível")
	}
	switch name {
	case "pair":
		var v struct{ Cloud, Code, Networks string }
		if json.Unmarshal(body, &v) != nil {
			return nil, errors.New("dados inválidos")
		}
		c.Cloud, c.Discovery.AllowedCIDRs = strings.TrimRight(v.Cloud, "/"), nil
		for _, n := range strings.FieldsFunc(v.Networks, func(r rune) bool { return r == ',' || r == ' ' }) {
			p, e := netip.ParsePrefix(n)
			if e != nil || !p.Addr().IsPrivate() && !p.Addr().IsLoopback() || p.Bits() < 16 {
				return nil, errors.New("informe redes locais, como 192.168.10.0/24")
			}
			c.Discovery.AllowedCIDRs = append(c.Discovery.AllowedCIDRs, p.String())
		}
		if e := saveConfig(a.path, c); e != nil {
			return nil, e
		}
		return nil, pair(c.Cloud, strings.TrimSpace(v.Code), c.StateDir, c.CommandPublicKey)
	case "inspect", "channel":
		var f channelForm
		if json.Unmarshal(body, &f) != nil {
			return nil, errors.New("dados inválidos")
		}
		at := -1
		for i, d := range c.Devices {
			if d.ID == f.ID && f.ID != "" {
				at = i
			}
		}
		if f.ID != "" && at < 0 {
			return nil, errors.New("canal não encontrado")
		}
		var old *DeviceConfig
		if at >= 0 {
			old = &c.Devices[at]
		}
		if f.Remove && at >= 0 {
			c.Devices = append(c.Devices[:at], c.Devices[at+1:]...)
			return nil, saveConfig(a.path, c)
		}
		d := f.device(old)
		if name == "inspect" {
			ap, e := netip.ParseAddrPort(d.Address)
			if e != nil || !Allowed(ap.Addr().String(), c.Discovery.AllowedCIDRs) {
				return nil, errors.New("endereço fora da rede autorizada")
			}
			d.Driver, d.Video.Mode = "onvif", "onvif"
			return a.look(d)
		}
		if at < 0 {
			d.ID = newUUID() // identificador novo e exclusivo por canal; nunca reaproveitado
			c.Devices = append(c.Devices, d)
		} else {
			c.Devices[at] = d
		}
		if e := saveConfig(a.path, c); e != nil {
			return nil, e
		}
		return map[string]string{"id": d.ID}, nil
	}
	return nil, errors.New("ação desconhecida")
}

func (a *assistant) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	if r.Host != strings.TrimPrefix(a.origin, "http://") { // bloqueia página externa apontando DNS para 127.0.0.1
		w.WriteHeader(403)
		return
	}
	if r.Method == "GET" && r.URL.Path == "/" {
		page, _, _ := strings.Cut(string(assistPage), "/*SCRIPT*/")
		h.Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, page)
		return
	}
	if r.Method == "GET" && r.URL.Path == "/app.js" {
		_, js, _ := strings.Cut(string(assistPage), "/*SCRIPT*/")
		h.Set("Content-Type", "text/javascript; charset=utf-8")
		io.WriteString(w, js)
		return
	}
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Local-Key")), []byte(a.token)) != 1 || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != a.origin) {
		w.WriteHeader(401)
		return
	}
	h.Set("Content-Type", "application/json")
	if r.Method == "GET" && r.URL.Path == "/state" {
		json.NewEncoder(w).Encode(a.state())
		return
	}
	if r.Method != "POST" {
		w.WriteHeader(404)
		return
	}
	body, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 16384))
	var out any
	if e == nil {
		out, e = a.action(strings.TrimPrefix(r.URL.Path, "/"), body)
	}
	if e != nil {
		w.WriteHeader(422)
		json.NewEncoder(w).Encode(map[string]string{"error": e.Error()})
		return
	}
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "data": out})
}

// rotate troca a credencial: grava o novo segredo como pendente, envia só o hash e efetiva depois do aceite.
func rotate(cfg Config, st *Store) error {
	c := &Cloud{Base: strings.TrimRight(cfg.Cloud, "/"), HTTP: &http.Client{Timeout: 15 * time.Second, CheckRedirect: noRedirect}, Secret: st.S.Secret}
	if st.S.NextSecret == "" {
		st.S.NextSecret = newID() + newID()
		if e := st.Save(); e != nil {
			return e
		}
	}
	sum := sha256.Sum256([]byte(st.S.NextSecret))
	e := c.Rotate(hex.EncodeToString(sum[:]))
	if errors.Is(e, errRevoked) { // interrompido depois do aceite: a nuvem já usa a nova
		c.Secret = st.S.NextSecret
		if _, e2 := c.Heartbeat([]DeviceReport{}); e2 != nil {
			return errRevoked
		}
		e = nil
	}
	if e != nil {
		return e
	}
	st.S.Secret, st.S.NextSecret = st.S.NextSecret, ""
	return st.Save()
}

func localCLI(action string, args []string) error {
	fs := flag.NewFlagSet(action, flag.ContinueOnError)
	path := fs.String("config", "/etc/pp-gateway/config.json", "configuração local")
	port := fs.Int("port", 18890, "porta local do assistente")
	if e := fs.Parse(args); e != nil {
		return e
	}
	probe := func(addr string) bool { return ProbeRTSP(addr, 2*time.Second) }
	if action == "assist" {
		if e := os.MkdirAll(filepath.Dir(*path), 0o700); e != nil {
			return e
		}
		l, e := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
		if e != nil {
			return errors.New("porta local ocupada")
		}
		a := &assistant{path: *path, token: newID() + newID(), origin: "http://" + l.Addr().String(), probe: probe, look: inspectONVIF}
		fmt.Printf("Abra neste computador: %s/#%s\nEncerre com Ctrl+C ao terminar.\n", a.origin, a.token)
		return (&http.Server{Handler: a, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 8192}).Serve(l)
	}
	c, e := loadConfig(*path)
	if e != nil {
		return e
	}
	st, e := OpenStore(c.StateDir)
	if e != nil || st.S.Secret == "" {
		return errors.New("gateway não pareado")
	}
	if action == "rotate" {
		if e := rotate(c, st); e != nil {
			return e
		}
		log.Info("credencial trocada", "gateway", st.S.GatewayID)
		return nil
	}
	// check: diagnóstico por canal, sem endereço nem senha
	s := newSide(c, st)
	type line struct {
		ID, Name string
		RTSP     bool
		Image    string
		Archive  int
	}
	out := []line{}
	for _, d := range c.Devices {
		if d.Video == nil {
			continue
		}
		l := line{d.ID, d.Name, probe(d.Address), "sem medição", len(scanArchive(c.ArchiveDir, d.ID))}
		if s.frame != nil {
			l.Image = "não decodificou"
			if _, e := s.frame(d); e == nil {
				l.Image = "decodificada agora"
			}
		}
		out = append(out, l)
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"versao": Version, "gateway": st.S.GatewayID, "canais": out})
}
