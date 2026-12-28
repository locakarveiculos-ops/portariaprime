package main

// Relato lateral após o heartbeat: fonte de cada canal, imagem conferida, energia, gravações, eventos de sensores e
// chamadas. Só leitura e relato; nenhuma decisão de acesso é tomada aqui. Métrica que não foi medida não é enviada.
import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/bits"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type sideState struct {
	cfg     Config
	st      *Store
	mu      sync.Mutex
	images  map[string]imageState
	dials   []DialResult
	frame   func(DeviceConfig) (uint64, error)
	powerFS string
	probed  time.Time
}
type imageState struct {
	hash    uint64
	decoded time.Time
	changed time.Time
}

func newSide(cfg Config, st *Store) *sideState {
	s := &sideState{cfg: cfg, st: st, images: map[string]imageState{}, powerFS: "/sys/class/power_supply"}
	if cfg.FFmpeg != "" && cfg.ProbeSeconds > 0 {
		s.frame = func(d DeviceConfig) (uint64, error) { return grabFrame(cfg.FFmpeg, d) }
	}
	return s
}

// sourceRef identifica equipamento + canal + perfil sem revelar endereço: mudou, a nuvem exige nova avaliação.
func sourceRef(gateway string, d DeviceConfig) string {
	v := d.Video
	if v == nil {
		v = &VideoConfig{}
	}
	parts := []string{gateway, d.ID, d.Address, v.Mode, strconv.Itoa(v.Channel), strconv.Itoa(v.Subtype), v.Path, v.Profile}
	if x := v.Detail; x != nil {
		parts = append(parts, "detalhe", x.Mode, strconv.Itoa(x.Channel), strconv.Itoa(x.Subtype), x.Path, x.Profile)
	}
	sum := sha256.Sum256([]byte(strings.Join(parts, "\n")))
	return hex.EncodeToString(sum[:])
}

// noteFrame: imagem idêntica (até 1 bit de diferença) por mais de 2 min conta como congelada.
func (s *sideState) noteFrame(id string, hash uint64, now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	x := s.images[id]
	if x.decoded.IsZero() || bits.OnesCount64(x.hash^hash) > 1 {
		x.changed, x.hash = now, hash
	}
	x.decoded = now
	s.images[id] = x
}
func (s *sideState) telemetry(probe func(string) bool, now time.Time) []DeviceTelemetry {
	if s.frame != nil && now.Sub(s.probed) >= time.Duration(s.cfg.ProbeSeconds)*time.Second {
		s.probed = now
		var wg sync.WaitGroup
		gate := make(chan struct{}, 2) // no máximo 2 decodificações ao mesmo tempo
		for _, d := range s.cfg.Devices {
			if d.Video == nil {
				continue
			}
			wg.Add(1)
			go func(d DeviceConfig) {
				defer wg.Done()
				gate <- struct{}{}
				defer func() { <-gate }()
				if h, e := s.frame(d); e == nil {
					s.noteFrame(d.ID, h, now)
				}
			}(d)
		}
		wg.Wait()
	}
	power, battery := readPower(s.powerFS)
	out := []DeviceTelemetry{}
	for _, d := range s.cfg.Devices {
		if d.Driver == "simulator" && d.Video == nil {
			continue
		}
		t := DeviceTelemetry{ID: d.ID, Source: sourceRef(s.st.S.GatewayID, d), Power: power, Battery: battery, Detail: d.Video != nil && d.Video.Detail != nil}
		start := time.Now()
		ok := d.Address != "" && probe(d.Address)
		t.RTSP = &ok
		if ok {
			ms := int(time.Since(start).Milliseconds())
			t.LatencyMS = &ms
		}
		s.mu.Lock()
		if x, has := s.images[d.ID]; has {
			t.DecodedAt = x.decoded.UTC().Format(time.RFC3339)
			if x.decoded.Sub(x.changed) > 2*time.Minute {
				t.FrozenSince = x.changed.UTC().Format(time.RFC3339)
			}
		}
		s.mu.Unlock()
		if s.cfg.ArchiveDir != "" {
			if t.Archive = ranges(scanArchive(s.cfg.ArchiveDir, d.ID)); len(t.Archive) > maxRanges {
				t.Archive = t.Archive[len(t.Archive)-maxRanges:] // gravação muito picotada: o índice guarda o mais recente
			}
			t.Storage = diskUsed(s.cfg.ArchiveDir)
		}
		out = append(out, t)
	}
	return out
}

// Eventos de adaptadores locais (sensor, leitor): um arquivo JSON por evento em <estado>/events. Só some depois do aceite.
func (s *sideState) events() ([]json.RawMessage, []string) {
	dir := filepath.Join(s.cfg.StateDir, "events")
	names, _ := filepath.Glob(filepath.Join(dir, "*.json"))
	sort.Strings(names)
	var out []json.RawMessage
	var used []string
	for _, n := range names {
		if len(out) == 100 {
			break
		}
		b, e := os.ReadFile(n)
		var v struct {
			EventID  string `json:"event_id"`
			DeviceID string `json:"device_id"`
			Kind     string `json:"kind"`
			At       string `json:"at"`
		}
		_, bad := time.Parse(time.RFC3339, v.At)
		if e == nil && json.Unmarshal(b, &v) == nil {
			_, bad = time.Parse(time.RFC3339, v.At)
		}
		if e != nil || len(b) > 2048 || v.EventID == "" || !uuidRE.MatchString(v.DeviceID) || v.Kind == "" || bad != nil {
			os.Rename(n, n+".invalido")
			continue
		}
		out, used = append(out, b), append(used, n)
	}
	return out, used
}

const (
	maxRanges = 500       // trechos de gravação por canal no índice
	maxBody   = 200 << 10 // a nuvem aceita 256 KiB por envio
)

// batches divide a telemetria em envios que cabem no limite da nuvem.
func batches(all []DeviceTelemetry) [][]DeviceTelemetry {
	out, size := [][]DeviceTelemetry{{}}, 0
	for _, t := range all {
		b, _ := json.Marshal(t)
		if size > 0 && (size+len(b) > maxBody || len(out[len(out)-1]) == 40) {
			out, size = append(out, []DeviceTelemetry{}), 0
		}
		out[len(out)-1] = append(out[len(out)-1], t)
		size += len(b)
	}
	return out
}

func (s *sideState) sync(c *Cloud, probe func(string) bool) error {
	ev, files := s.events()
	s.mu.Lock()
	results := append([]DialResult{}, s.dials...)
	s.mu.Unlock()
	var r SyncResp
	for i, part := range batches(s.telemetry(probe, time.Now())) {
		req := SyncReq{Telemetry: part}
		if i == 0 {
			req.Events, req.Dials = ev, results
		}
		x, e := c.Sync(req)
		if errors.Is(e, errMissing) {
			return nil // nuvem anterior a esta versão: segue só com o heartbeat, eventos preservados
		}
		if e != nil {
			return e
		}
		if i == 0 {
			r = x
		} else {
			r.Dials = append(r.Dials, x.Dials...)
		}
	}
	if !r.Suspended {
		for _, f := range files {
			os.Remove(f)
		}
	}
	s.mu.Lock()
	s.dials = s.dials[min(len(results), len(s.dials)):]
	s.mu.Unlock()
	for _, d := range r.Dials {
		if e := acceptDial(s.st, d, time.Now()); e != nil {
			log.Warn("chamada recusada", "motivo", e.Error())
			s.note(DialResult{d.Nonce, "falhou", "recusada pelo gateway"})
			continue
		}
		go func(d Dial) {
			state, detail := dial(s.cfg.SIP, d, &http.Client{Timeout: 5 * time.Second, CheckRedirect: noRedirect}, 30*time.Second, time.Second)
			s.note(DialResult{d.Nonce, state, detail})
		}(d)
	}
	return nil
}
func (s *sideState) note(r DialResult) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dials = append(s.dials, r)
}

// readPower: Linux expõe fonte e bateria em arquivos. Sem essa informação, devolve vazio (nunca "na rede" presumido).
func readPower(root string) (string, *int) {
	items, e := os.ReadDir(root)
	if e != nil {
		return "", nil
	}
	read := func(n, f string) string {
		b, _ := os.ReadFile(filepath.Join(root, n, f))
		return strings.TrimSpace(string(b))
	}
	power, known := "", false
	var pct *int
	for _, i := range items {
		switch read(i.Name(), "type") {
		case "Mains", "UPS":
			if v := read(i.Name(), "online"); v != "" {
				known = true
				if v == "1" {
					power = "rede"
				}
			}
		case "Battery":
			if n, e := strconv.Atoi(read(i.Name(), "capacity")); e == nil && n >= 0 && n <= 100 {
				pct = &n
			}
		}
	}
	if known && power == "" {
		power = "bateria"
	}
	return power, pct
}

// grabFrame decodifica um quadro pela rede local e devolve uma impressão de 64 bits. A URL (com credencial) vai pela
// entrada padrão, em lista de concatenação, para não aparecer na lista de processos.
func grabFrame(bin string, d DeviceConfig) (uint64, error) {
	src, e := resolveSource(d)
	if e != nil {
		return 0, e
	}
	ctx, stop := context.WithTimeout(context.Background(), 12*time.Second)
	defer stop()
	cmd := exec.CommandContext(ctx, bin, "-v", "quiet", "-protocol_whitelist", "file,pipe,fd,rtsp,rtp,tcp,crypto", "-f", "concat", "-safe", "0", "-i", "pipe:0", "-frames:v", "1", "-vf", "scale=8:8,format=gray", "-f", "rawvideo", "pipe:1")
	cmd.Stdin = strings.NewReader("ffconcat version 1.0\nfile '" + strings.ReplaceAll(src, "'", "%27") + "'\noption rtsp_transport tcp\n")
	b, e := cmd.Output()
	if e != nil || len(b) < 64 {
		return 0, errors.New("imagem não decodificada")
	}
	return averageHash(b[:64]), nil
}
func averageHash(b []byte) uint64 {
	sum := 0
	for _, x := range b {
		sum += int(x)
	}
	var h uint64
	for i, x := range b {
		if int(x)*len(b) > sum {
			h |= 1 << i
		}
	}
	return h
}
