// Agente local do gateway Portaria Prime (Linux, serviço systemd). Conexão sempre de saída para a nuvem.
//
//	pp-gateway pair     -cloud https://portariaprime.com.br -code ABCDEFGH12 -state /var/lib/pp-gateway [-pubkey BASE64]
//	pp-gateway run      -config /etc/pp-gateway/config.json
//	pp-gateway discover -cidr 192.168.10.0/24      (ONVIF WS-Discovery só nas redes informadas)
//	pp-gateway version
//
// Segurança: comando só executa com assinatura Ed25519 válida da nuvem (chave fixada no pareamento), dentro da
// validade, com nonce inédito e sequência crescente — gravados antes da execução. Offline: nenhuma decisão de acesso é
// tomada localmente (falha fechada); resultados pendentes ficam na fila persistente. Credenciais de câmeras ficam no
// arquivo local e nunca são enviadas. Logs estruturados (JSON) sem segredos.
package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"math"
	mrand "math/rand/v2"
	"net/http"
	"os"
	"strings"
	"time"
)

const Version = "1.2.0"

type Config struct {
	Cloud            string         `json:"cloud"`
	StateDir         string         `json:"state_dir"`
	HeartbeatSeconds int            `json:"heartbeat_seconds"`
	ClockSkewSeconds int            `json:"clock_skew_seconds"`
	CommandPublicKey string         `json:"command_public_key"` // opcional: se presente, precisa bater com o do pareamento
	Devices          []DeviceConfig `json:"devices"`
	ArchiveDir       string         `json:"archive_dir,omitempty"`   // gravações locais: <pasta>/<uuid>/<AAAAMMDDTHHMMSSZ>_<segundos>.mp4
	FFmpeg           string         `json:"ffmpeg,omitempty"`        // opcional: confere se a imagem decodifica
	ProbeSeconds     int            `json:"probe_seconds,omitempty"` // 0 = sem conferência de imagem (nuvem mostra "sem medição")
	SIP              SIPConfig      `json:"sip,omitempty"`
	Discovery        struct {
		AllowedCIDRs []string `json:"allowed_cidrs"`
	} `json:"discovery"`
}

var log = slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "uso: pp-gateway pair|run|assist|check|rotate|discover|inspect|video|serve|ptz|version")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "assist", "check", "rotate":
		if err := localCLI(os.Args[1], os.Args[2:]); err != nil {
			log.Error(os.Args[1], "motivo", err.Error())
			os.Exit(2)
		}
	case "video", "serve", "inspect", "ptz":
		if err := cameraCLI(os.Args[1], os.Args[2:]); err != nil {
			log.Error("CFTV", "motivo", err.Error())
			os.Exit(2)
		}
	case "version":
		fmt.Println("pp-gateway", Version)
	case "pair":
		fs := flag.NewFlagSet("pair", flag.ExitOnError)
		cloud, code, dir, pub := fs.String("cloud", "", "URL da nuvem"), fs.String("code", "", "código de pareamento"), fs.String("state", "/var/lib/pp-gateway", "pasta de estado"), fs.String("pubkey", "", "chave pública esperada (opcional)")
		fs.Parse(os.Args[2:])
		if err := pair(*cloud, *code, *dir, *pub); err != nil {
			log.Error("pareamento falhou", "erro", err.Error())
			os.Exit(1)
		}
	case "run":
		fs := flag.NewFlagSet("run", flag.ExitOnError)
		path := fs.String("config", "/etc/pp-gateway/config.json", "arquivo de configuração")
		once := fs.Bool("once", false, "um ciclo e sai (diagnóstico)")
		fs.Parse(os.Args[2:])
		cfg, err := loadConfig(*path)
		if err != nil {
			log.Error("configuração inválida", "erro", err.Error())
			os.Exit(2)
		}
		code := run(cfg, *once, nil)
		os.Exit(code)
	case "discover":
		fs := flag.NewFlagSet("discover", flag.ExitOnError)
		cidr := fs.String("cidr", "", "redes autorizadas, separadas por vírgula")
		fs.Parse(os.Args[2:])
		found, err := DiscoverONVIF(strings.Split(*cidr, ","), 3*time.Second, newID())
		if err != nil {
			log.Error("descoberta", "erro", err.Error())
			os.Exit(1)
		}
		json.NewEncoder(os.Stdout).Encode(found)
	default:
		fmt.Fprintln(os.Stderr, "comando desconhecido")
		os.Exit(2)
	}
}

func newID() string { b := make([]byte, 16); rand.Read(b); return hex.EncodeToString(b) }

func loadConfig(path string) (Config, error) {
	var c Config
	b, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, err
	}
	if !originOK(c.Cloud) {
		return c, errors.New("nuvem precisa ser https")
	}
	if c.HeartbeatSeconds <= 0 {
		c.HeartbeatSeconds = 30
	}
	if c.ClockSkewSeconds <= 0 {
		c.ClockSkewSeconds = 5
	}
	if err := validateInventory(&c, path); err != nil {
		return c, err
	}
	return c, nil
}

func pair(cloud, code, dir, expectPub string) error {
	if !originOK(cloud) {
		return errors.New("origem de pareamento inválida")
	}
	st, err := OpenStore(dir)
	if err != nil {
		return err
	}
	if st.S.Secret != "" {
		return errors.New("gateway já pareado (revogue o vínculo antigo e use outra pasta de estado)")
	}
	c := &Cloud{Base: strings.TrimRight(cloud, "/"), HTTP: &http.Client{Timeout: 15 * time.Second, CheckRedirect: noRedirect}}
	id, secret, pub, tenant, err := c.Pair(code, "pp-gateway/"+Version)
	if err != nil {
		return err
	}
	if pub == "" || secret == "" || id == "" {
		return errors.New("nuvem sem chave de assinatura de comandos: comandos seriam recusados")
	}
	if expectPub != "" && expectPub != pub {
		return errors.New("chave pública da nuvem diferente da esperada")
	}
	st.S.GatewayID, st.S.Secret, st.S.CommandPublicKey = id, secret, pub
	st.S.TenantID, st.S.Cloud = tenant, c.Base
	if err := st.Save(); err != nil {
		return err
	}
	log.Info("pareado", "gateway", id)
	return nil
}

// run devolve o código de saída: 0 normal (once), 3 revogado. stop (testes) encerra o laço.
func run(cfg Config, once bool, stop <-chan struct{}) int {
	st, err := OpenStore(cfg.StateDir)
	if err != nil || st.S.Secret == "" {
		log.Error("gateway não pareado", "estado", cfg.StateDir)
		return 2
	}
	if st.S.Cloud != "" && st.S.Cloud != strings.TrimRight(cfg.Cloud, "/") {
		log.Error("Nuvem não corresponde ao pareamento")
		return 2
	}
	if cfg.CommandPublicKey != "" && cfg.CommandPublicKey != st.S.CommandPublicKey {
		log.Error("chave pública configurada difere da fixada no pareamento")
		return 2
	}
	ob, err := OpenOutbox(cfg.StateDir)
	if err != nil {
		log.Error("fila local ilegível", "erro", err.Error())
		return 2
	}
	c := &Cloud{Base: strings.TrimRight(cfg.Cloud, "/"), HTTP: &http.Client{Timeout: 15 * time.Second, CheckRedirect: noRedirect}, Secret: st.S.Secret}
	probe := func(addr string) bool { return ProbeRTSP(addr, 2*time.Second) }
	side := newSide(cfg, st)
	failures := 0
	for {
		err := cycle(cfg, st, ob, c, probe)
		if err == nil {
			if e := side.sync(c, probe); errors.Is(e, errRevoked) {
				err = e
			} else if e != nil {
				log.Warn("telemetria não enviada", "erro", e.Error())
			}
		}
		if errors.Is(err, errRevoked) {
			log.Error("credencial revogada pela administração: parando (fila preservada)")
			return 3
		}
		if err != nil {
			failures++
		} else {
			failures = 0
		}
		if once {
			if err != nil {
				return 1
			}
			return 0
		}
		// Intervalo com jitter ±10% e backoff exponencial em falha (até 5 min).
		base := float64(cfg.HeartbeatSeconds)
		if failures > 0 {
			base = math.Min(300, base*math.Pow(2, float64(failures)))
		}
		wait := time.Duration(base*(0.9+0.2*mrand.Float64())) * time.Second
		select {
		case <-stop:
			return 0
		case <-time.After(wait):
		}
	}
}

func cycle(cfg Config, st *Store, ob *Outbox, c *Cloud, probe func(string) bool) error {
	if err := ob.Flush(c.SendResult, time.Now()); err != nil {
		if errors.Is(err, errRevoked) {
			return err
		}
		log.Warn("resultados pendentes ficaram na fila", "itens", len(ob.Items), "erro", err.Error())
		return err
	}
	hb, err := c.Heartbeat(Report(cfg.Devices, probe))
	if err != nil {
		if !errors.Is(err, errRevoked) {
			log.Warn("heartbeat falhou", "erro", err.Error())
		}
		return err
	}
	if hb.GatewayID != st.S.GatewayID {
		return errors.New("gateway divergente")
	}
	if hb.Suspended {
		log.Info("módulo Portaria desligado na nuvem: nenhum comando")
		return nil
	}
	st.PruneNonces(time.Now())
	for _, cmd := range hb.Commands {
		res := Result{CommandID: cmd.ID, Seq: cmd.Seq, Nonce: cmd.Nonce, CreatedAt: time.Now().UTC()}
		if err := Accept(st, cmd, time.Now(), time.Duration(cfg.ClockSkewSeconds)*time.Second); err != nil {
			var rej RejectError
			if errors.As(err, &rej) {
				log.Warn("comando recusado", "comando", cmd.ID, "motivo", rej.Why)
				res.Result, res.Detail = "failed", "recusado pelo gateway: "+rej.Why
			} else {
				log.Error("estado local não gravou: comando não executado", "erro", err.Error())
				continue
			}
		} else {
			res.Result, res.Detail = Execute(cfg.Devices, cmd)
			log.Info("comando executado", "comando", cmd.ID, "acao", cmd.Action, "resultado", res.Result, "simulado", cmd.Simulated)
		}
		if err := ob.Push(res); err != nil {
			log.Error("fila local não gravou", "erro", err.Error())
		}
	}
	return ob.Flush(c.SendResult, time.Now())
}
