package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type VideoConfig struct {
	Mode     string `json:"mode"`
	Channel  int    `json:"channel,omitempty"`
	Subtype  int    `json:"subtype,omitempty"`
	Path     string `json:"path,omitempty"`
	Profile  string `json:"profile,omitempty"`
	Service  string `json:"service,omitempty"`
	AllowPTZ bool   `json:"allow_ptz,omitempty"`
	// Fluxo principal opcional para ver um canal sozinho. O mosaico continua no subfluxo acima.
	Detail *VideoConfig `json:"detail,omitempty"`
}

var uuidRE = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

func noRedirect(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
func originOK(x string) bool {
	u, e := url.Parse(x)
	return e == nil && u.Hostname() != "" && u.User == nil && (u.Path == "" || u.Path == "/") && u.RawQuery == "" && u.Fragment == "" && !u.ForceQuery &&
		(u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost"))
}
func privateFile(path string) bool {
	f, err := os.Lstat(path)
	return err == nil && f.Mode().IsRegular() && f.Mode().Perm()&0077 == 0
}
func validateInventory(c *Config, path string) error {
	if len(c.Devices) > 50 {
		return errors.New("limite de 50 dispositivos por gateway")
	}
	seen := map[string]bool{}
	for _, d := range c.Devices {
		if !uuidRE.MatchString(d.ID) || seen[d.ID] {
			return errors.New("use UUIDs únicos em minúsculas")
		}
		seen[d.ID] = true
		if d.Driver == "simulator" && d.Video == nil {
			continue
		}
		if !privateFile(path) {
			return errors.New("proteja a configuração com modo 0600")
		}
		if (d.Driver != "rtsp" && d.Driver != "onvif") || (d.DeviceType != "camera" && d.DeviceType != "nvr") {
			return errors.New("tipo de fonte inválido")
		}
		ap, e := netip.ParseAddrPort(d.Address)
		if e != nil || ap.Port() == 0 || !ap.Addr().Is4() || (!ap.Addr().IsPrivate() && !ap.Addr().IsLoopback()) || !Allowed(ap.Addr().String(), c.Discovery.AllowedCIDRs) {
			return errors.New("endereço fora da rede local autorizada")
		}
		v := d.Video
		if v == nil {
			continue
		} // equipamento legado, apenas inventário
		if v.Detail != nil {
			if v.Detail.Detail != nil || v.Detail.Mode != v.Mode || v.Detail.Channel != v.Channel || v.Detail.AllowPTZ {
				return errors.New("o fluxo de detalhe precisa ser do mesmo canal")
			}
			probe := d
			probe.Video = v.Detail
			if v.Detail.Mode != "onvif" {
				if _, e := manualSource(probe); e != nil || v.Detail.Subtype < 0 || v.Detail.Subtype > 2 {
					return errors.New("fluxo de detalhe inválido")
				}
			}
		}
		if !slices.Contains(d.Capabilities, "stream") || d.Name == "" || d.Model == "" || d.Firmware == "" || d.Vendor == "" || ((d.Username == "") != (d.Password == "")) {
			return errors.New("confira credencial, fabricante, modelo, firmware, nome e capacidade stream")
		}
		if v.Channel < 0 || v.Channel > 1024 || v.Subtype < 0 || v.Subtype > 2 {
			return errors.New("canal ou subfluxo inválido")
		}
		switch v.Mode {
		case "intelbras":
			if v.Channel == 0 || v.Path != "" || v.Profile != "" || d.Driver != "rtsp" {
				return errors.New("confira canal e driver Intelbras")
			}
		case "rtsp":
			if d.Driver != "rtsp" || v.Path == "" || v.Profile != "" || v.Subtype != 0 {
				return errors.New("informe apenas o caminho RTSP")
			}
			if _, e := manualSource(d); e != nil {
				return e
			}
		case "onvif":
			if _, err := serviceURL(d); err != nil {
				return err
			}
			if d.Driver != "onvif" || v.Path != "" || v.Subtype != 0 {
				return errors.New("selecione o perfil ONVIF")
			}
		default:
			return errors.New("modo de vídeo desconhecido")
		}
		if v.Mode != "onvif" && (v.AllowPTZ || v.Service != "") {
			return errors.New("serviço e PTZ exigem ONVIF")
		}
	}
	return nil
}

func manualSource(d DeviceConfig) (*url.URL, error) {
	v := d.Video
	path := v.Path
	if v.Mode == "intelbras" {
		path = fmt.Sprintf("/cam/realmonitor?channel=%d&subtype=%d", v.Channel, v.Subtype)
	}
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || strings.ContainsAny(path, "#\r\n\\") {
		return nil, errors.New("caminho RTSP inválido")
	}
	u, e := url.Parse("rtsp://" + d.Address + path)
	if e != nil || u.Host != d.Address || u.User != nil || u.Fragment != "" || strings.ContainsAny(u.Path, "\r\n\\") {
		return nil, errors.New("rota RTSP inválida")
	}
	return u, nil
}
func resolveSource(d DeviceConfig) (string, error) {
	var u *url.URL
	var err error
	if d.Video.Mode == "onvif" {
		u, err = streamURI(d)
	} else {
		u, err = manualSource(d)
	}
	if err != nil {
		return "", err
	}
	if d.Username != "" {
		u.User = url.UserPassword(d.Username, d.Password)
	}
	return u.String(), nil
}
func mediaConfig(c Config, st State, port int) (map[string]any, error) {
	if !uuidRE.MatchString(st.GatewayID) || !uuidRE.MatchString(st.TenantID) || st.Secret == "" || st.Cloud == "" || st.Cloud != strings.TrimSuffix(c.Cloud, "/") || !originOK(st.Cloud) {
		return nil, errors.New("pareamento ausente, antigo ou de outra origem")
	}
	if port < 1024 || port > 65535 {
		return nil, errors.New("porta HLS inválida")
	}
	paths := map[string]any{}
	sources := map[string]bool{}
	for _, d := range c.Devices {
		if d.Video == nil {
			continue
		}
		if !uuidRE.MatchString(d.ID) {
			return nil, errors.New("identificador de canal inválido")
		}
		src, e := resolveSource(d)
		if e != nil {
			if d.Video.Mode == "onvif" {
				// Uma câmera indisponível não deve impedir a abertura das demais.
				// Não reutilizar URI antiga nem adotar outro perfil automaticamente.
				log.Warn("canal ONVIF fora da configuração de mídia, confira inspect e regenere após a correção", "canal", d.ID)
				continue
			}
			return nil, fmt.Errorf("canal %s: %w", d.ID, e)
		}
		u, _ := url.Parse(src)
		u.User = nil
		if sources[u.String()] {
			return nil, errors.New("dois canais apontam para o mesmo fluxo")
		}
		sources[u.String()] = true
		add := func(name, src string) {
			paths[name] = map[string]any{"source": src, "sourceOnDemand": true, "sourceOnDemandStartTimeout": "12s", "sourceOnDemandCloseAfter": "10s", "rtspTransport": "tcp", "record": false}
		}
		add("prime/"+st.TenantID+"/"+d.ID, src)
		if d.Video.Detail != nil {
			main := d
			main.Video = d.Video.Detail
			full, e := resolveSource(main)
			if e != nil || full == src {
				log.Warn("fluxo de detalhe ignorado; o canal segue no subfluxo", "canal", d.ID)
				continue
			}
			add("prime/"+st.TenantID+"/"+d.ID+"/hd", full)
		}
	}
	if len(paths) == 0 {
		return nil, errors.New("nenhum canal de vídeo configurado")
	}
	return map[string]any{
		"logLevel": "error", "api": false, "metrics": false, "pprof": false, "playback": false, "ui": false,
		"authMethod": "jwt", "authJWTJWKS": st.Cloud + "/api/totem/media-jwks", "authJWTIssuer": "portaria-prime", "authJWTAudience": "prime-video", "authJWTClaimKey": "mediamtx_permissions",
		"rtsp": false, "rtmp": false, "webrtc": false, "srt": false, "moq": false, "hls": true, "hlsVariant": "fmp4", "hlsAlwaysRemux": false, "hlsMuxerCloseAfter": "10s", "hlsSegmentCount": 5,
		"hlsCDNSecret": newID() + newID(), "hlsAddress": net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), "hlsAllowOrigins": []string{st.Cloud}, "paths": paths}, nil
}
func writePrivate(path string, cfg any) error {
	parent, e := os.Stat(filepath.Dir(path))
	if e != nil || !parent.IsDir() || parent.Mode().Perm()&0077 != 0 || filepath.Ext(path) != ".yml" {
		return errors.New("use arquivo .yml em diretório privado 0700")
	}
	f, e := os.CreateTemp(filepath.Dir(path), ".video-")
	if e != nil {
		return errors.New("não foi possível criar configuração privada")
	}
	defer os.Remove(f.Name())
	enc := json.NewEncoder(f)
	enc.SetEscapeHTML(false)
	e = enc.Encode(cfg)
	if err := f.Close(); err != nil || e != nil {
		return errors.New("gravação incompleta")
	}
	return os.Rename(f.Name(), path)
}
func cameraCLI(action string, args []string) error {
	fs := flag.NewFlagSet(action, flag.ContinueOnError)
	path := fs.String("config", "/etc/pp-gateway/config.json", "configuração local")
	out := fs.String("out", "/run/pp-video/mediamtx.yml", "saída privada")
	defaultPort := 18888
	if action == "serve" {
		defaultPort = 18889
	}
	port := fs.Int("port", defaultPort, "porta HLS em loopback")
	id := fs.String("device", "", "UUID da fonte ONVIF")
	motion := fs.String("move", "", "left, right, up, down, in, out ou stop")
	confirm := fs.Bool("confirm", false, "operador local confirma o movimento")
	if err := fs.Parse(args); err != nil {
		return err
	}
	c, e := loadConfig(*path)
	if e != nil {
		return e
	}
	st, e := OpenStore(c.StateDir)
	if e != nil || st.S.Secret == "" || st.S.Cloud != strings.TrimSuffix(c.Cloud, "/") || !uuidRE.MatchString(st.S.TenantID) || !uuidRE.MatchString(st.S.GatewayID) {
		return errors.New("confira o pareamento do gateway")
	}
	if action == "serve" {
		return serveMedia(c, st.S, *out, *port)
	}
	if action == "video" {
		m, e := mediaConfig(c, st.S, *port)
		if e != nil {
			return e
		}
		if e = writePrivate(*out, m); e != nil {
			return e
		}
		log.Info("configuração de mídia criada", "canais", len(m["paths"].(map[string]any)), "porta_local", *port)
		return nil
	}
	for _, d := range c.Devices {
		if d.ID != *id || d.Video == nil || d.Video.Mode != "onvif" {
			continue
		}
		if action == "ptz" {
			if e := movePTZ(d, *motion, *confirm); e != nil {
				return e
			}
			log.Info("PTZ aceito pelo serviço, confira a imagem", "dispositivo", d.ID, "ação", *motion)
			return nil
		}
		report, e := inspectONVIF(d)
		if e != nil {
			return e
		}
		return json.NewEncoder(os.Stdout).Encode(report)
	}
	return errors.New("selecione uma fonte ONVIF cadastrada")
}
