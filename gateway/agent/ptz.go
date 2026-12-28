package main

// Movimento motorizado remoto. Cada passo chega com ticket de 5 s, concessão e sequência; passo repetido, antigo ou
// vencido é descartado. Homem-morto: sem novo passo em 1,5 s, o agente manda parar sozinho (perda de foco ou de rede).
import (
	"net/http"
	"strings"
	"sync"
	"time"
)

type motor struct {
	seq   int64
	timer *time.Timer
}
type ptzGuard struct {
	mu      sync.Mutex
	devices map[string]DeviceConfig
	state   map[string]*motor
	born    int64
	dead    time.Duration
	move    func(DeviceConfig, string) error
}

func newPTZGuard(c Config, st State) *ptzGuard {
	g := &ptzGuard{devices: map[string]DeviceConfig{}, state: map[string]*motor{}, born: time.Now().Unix(), dead: 1500 * time.Millisecond, move: func(d DeviceConfig, m string) error { return movePTZ(d, m, true) }}
	for _, d := range c.Devices {
		if d.Video != nil && d.Video.AllowPTZ {
			g.devices[st.TenantID+"/"+d.ID] = d
		}
	}
	return g
}

// step devolve o status HTTP. A sequência é registrada antes do movimento.
func (g *ptzGuard) step(id string, c sideClaims) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	d, ok := g.devices[id]
	if !ok {
		return 501
	}
	m := g.state[id]
	if m == nil {
		m = &motor{}
		g.state[id] = m
	}
	if c.PP.Seq <= m.seq || c.Iat < g.born || !uuidRE.MatchString(c.PP.Lease) {
		return 409 // repetido, fora de ordem ou emitido antes deste processo
	}
	m.seq = c.PP.Seq
	if m.timer != nil {
		m.timer.Stop()
		m.timer = nil
	}
	if e := g.move(d, c.PP.Move); e != nil {
		return 502
	}
	if c.PP.Move != "stop" {
		m.timer = time.AfterFunc(g.dead, func() {
			g.mu.Lock()
			defer g.mu.Unlock()
			if e := g.move(d, "stop"); e != nil {
				log.Warn("parada automática não confirmada", "canal", d.ID)
			}
		})
	}
	return 204
}
func (p *relay) servePTZ(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/ptz/")
	if parts := strings.Split(id, "/"); len(parts) != 2 || !uuidRE.MatchString(parts[0]) || !uuidRE.MatchString(parts[1]) || r.URL.RawQuery != "" || p.motors == nil {
		w.WriteHeader(403)
		return
	}
	pub := p.key(r.Context(), w)
	if pub == nil {
		return
	}
	c, ok := authorizeSide(r.Header.Get("Authorization"), "prime-ptz", id, pub, time.Now().Unix(), 5)
	if !ok {
		w.WriteHeader(401)
		return
	}
	w.WriteHeader(p.motors.step(id, c))
}
