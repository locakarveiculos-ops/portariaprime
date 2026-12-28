package main

// Operações ONVIF unicast somente em um destino cadastrado. Não segue redirecionamentos.
// PasswordDigest usa a fórmula definida pelo UsernameToken Profile (não é armazenamento de senhas).
import (
	"bytes"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	nsDevice    = "http://www.onvif.org/ver10/device/wsdl"
	nsMedia     = "http://www.onvif.org/ver10/media/wsdl"
	nsMedia2    = "http://www.onvif.org/ver20/media/wsdl"
	nsPTZ       = "http://www.onvif.org/ver20/ptz/wsdl"
	nsRecording = "http://www.onvif.org/ver10/recording/wsdl"
	nsSearch    = "http://www.onvif.org/ver10/search/wsdl"
	nsReplay    = "http://www.onvif.org/ver10/replay/wsdl"
	ws          = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-"
)

type mediaProfile struct {
	Token   string `xml:"token,attr"`
	Name    string `xml:"Name"`
	Encoder struct {
		Encoding string `xml:"Encoding"`
	} `xml:"VideoEncoderConfiguration"`
	PTZ   *struct{} `xml:"PTZConfiguration"`
	Extra struct {
		Encoder struct {
			Encoding string `xml:"Encoding"`
		} `xml:"VideoEncoder"`
		PTZ *struct{} `xml:"PTZ"`
	} `xml:"Configurations"`
}
type recordingSummary struct {
	NumberRecordings    *int64
	DataFrom, DataUntil string
}
type archiveSummary struct {
	Count             int64
	FromUTC, UntilUTC string
}

// O serviço de busca resume o gravador inteiro. Não mapeia imagens a um canal.
// O agente não grava nem envia este resumo à nuvem.
func archiveWindow(d DeviceConfig, target string) (*archiveSummary, error) {
	b, err := soap(d, target, nsSearch, "GetRecordingSummary", "")
	if err != nil {
		return nil, err
	}
	s := b.Summary
	if s == nil || s.NumberRecordings == nil || *s.NumberRecordings < 0 {
		return nil, errors.New("resumo de gravações inválido")
	}
	view := &archiveSummary{Count: *s.NumberRecordings}
	if view.Count == 0 {
		return view, nil
	}
	from, e1 := time.Parse(time.RFC3339, strings.TrimSpace(s.DataFrom))
	until, e2 := time.Parse(time.RFC3339, strings.TrimSpace(s.DataUntil))
	if e1 != nil || e2 != nil || until.Before(from) {
		return nil, errors.New("período de gravação inválido")
	}
	view.FromUTC = from.UTC().Format(time.RFC3339Nano)
	view.UntilUTC = until.UTC().Format(time.RFC3339Nano)
	return view, nil
}

type soapBody struct {
	Summary  *recordingSummary                                      `xml:"GetRecordingSummaryResponse>Summary"`
	Fault    *struct{}                                              `xml:"Fault"`
	Info     *struct{ Manufacturer, Model, FirmwareVersion string } `xml:"GetDeviceInformationResponse"`
	Services []struct{ Namespace, XAddr string }                    `xml:"GetServicesResponse>Service"`
	Profiles []mediaProfile                                         `xml:"GetProfilesResponse>Profiles"`
	URI      string                                                 `xml:"GetStreamUriResponse>MediaUri>Uri"`
	URI2     string                                                 `xml:"GetStreamUriResponse>Uri"`
	Moved    *struct{}                                              `xml:"RelativeMoveResponse"`
	Stopped  *struct{}                                              `xml:"StopResponse"`
}
type inventory struct {
	Manufacturer, Model, Firmware                  string
	Profiles                                       []profileInfo
	RecordingService, ReplayService, SearchService bool
	Archive                                        *archiveSummary `json:",omitempty"`
	ArchiveWarning                                 string          `json:",omitempty"`
}
type profileInfo struct {
	Token, Name, Encoding, Media string
	PTZ                          bool
}

func esc(s string) string { var b bytes.Buffer; xml.EscapeText(&b, []byte(s)); return b.String() }
func serviceURL(d DeviceConfig) (*url.URL, error) {
	ep, e := url.Parse(d.Video.Service)
	host, _, _ := net.SplitHostPort(d.Address)
	if e != nil || ep.Hostname() != host || ep.User != nil || ep.Fragment != "" || ep.RawQuery != "" || ep.Path == "" || (ep.Scheme != "http" && ep.Scheme != "https") {
		return nil, errors.New("serviço ONVIF fora do equipamento cadastrado")
	}
	return ep, nil
}
func wsse(user, pass string) string {
	if user == "" {
		return ""
	}
	nonce := make([]byte, 20)
	rand.Read(nonce)
	created := time.Now().UTC().Format(time.RFC3339)
	h := sha1.New()
	h.Write(nonce)
	io.WriteString(h, created)
	io.WriteString(h, pass)
	b64 := base64.StdEncoding.EncodeToString
	return `<s:Header><w:Security xmlns:w="` + ws + `wssecurity-secext-1.0.xsd" xmlns:u="` + ws + `wssecurity-utility-1.0.xsd" s:mustUnderstand="true"><w:UsernameToken><w:Username>` + esc(user) + `</w:Username><w:Password Type="` + ws + `username-token-profile-1.0#PasswordDigest">` + b64(h.Sum(nil)) + `</w:Password><w:Nonce EncodingType="` + ws + `soap-message-security-1.0#Base64Binary">` + b64(nonce) + `</w:Nonce><u:Created>` + created + `</u:Created></w:UsernameToken></w:Security></s:Header>`
}
func soap(d DeviceConfig, target, ns, op, args string) (soapBody, error) {
	var blank soapBody
	ep, e := serviceURL(d)
	if e != nil {
		return blank, e
	}
	x, e := url.Parse(target)
	if e != nil || x.Host != ep.Host || x.Scheme != ep.Scheme || x.User != nil || x.Fragment != "" || x.RawQuery != "" {
		return blank, errors.New("origem do serviço ONVIF divergente")
	}
	envelope := `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:m="` + ns + `" xmlns:tt="http://www.onvif.org/ver10/schema">` + wsse(d.Username, d.Password) + `<s:Body><m:` + op + `>` + args + `</m:` + op + `></s:Body></s:Envelope>`
	req, e := http.NewRequest("POST", x.String(), strings.NewReader(envelope))
	if e != nil {
		return blank, errors.New("solicitação ONVIF inválida")
	}
	req.Header.Set("Content-Type", `application/soap+xml; charset=utf-8; action="`+ns+"/"+op+`"`)
	client := http.Client{Timeout: 6 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}, CheckRedirect: noRedirect}
	res, e := client.Do(req)
	if e != nil {
		return blank, errors.New("conexão ONVIF indisponível")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return blank, fmt.Errorf("ONVIF %s respondeu HTTP %d", op, res.StatusCode)
	}
	var v struct{ Body soapBody }
	b, e := io.ReadAll(io.LimitReader(res.Body, 1048577))
	if e != nil || len(b) > 1048576 || xml.Unmarshal(b, &v) != nil || v.Body.Fault != nil {
		return blank, fmt.Errorf("ONVIF %s sem resposta válida", op)
	}
	return v.Body, nil
}
func services(d DeviceConfig) (map[string]string, error) {
	b, e := soap(d, d.Video.Service, nsDevice, "GetServices", "<m:IncludeCapability>false</m:IncludeCapability>")
	if e != nil {
		return nil, e
	}
	out := map[string]string{}
	for _, s := range b.Services {
		out[s.Namespace] = strings.TrimSpace(s.XAddr)
	}
	return out, nil
}
func profiles(d DeviceConfig, sv map[string]string) ([]profileInfo, error) {
	var out []profileInfo
	for _, ns := range []string{nsMedia2, nsMedia} {
		if sv[ns] == "" {
			continue
		}
		arg, label := "", "Media1"
		if ns == nsMedia2 {
			arg = "<m:Type>All</m:Type>"
			label = "Media2"
		}
		b, err := soap(d, sv[ns], ns, "GetProfiles", arg)
		if err != nil {
			continue
		}
		for _, p := range b.Profiles {
			if p.Token == "" || len(p.Token) > 128 {
				continue
			}
			codec := p.Encoder.Encoding
			if codec == "" {
				codec = p.Extra.Encoder.Encoding
			}
			out = append(out, profileInfo{p.Token, p.Name, codec, label, sv[nsPTZ] != "" && (p.PTZ != nil || p.Extra.PTZ != nil)})
		}
	}
	if len(out) == 0 {
		return nil, errors.New("nenhum perfil ONVIF acessível. Confira serviço, usuário de vídeo, relógio e firmware")
	}
	return out, nil
}
func inspectONVIF(d DeviceConfig) (inventory, error) {
	var out inventory
	b, e := soap(d, d.Video.Service, nsDevice, "GetDeviceInformation", "")
	if e != nil {
		return out, e
	}
	if b.Info == nil {
		return out, errors.New("equipamento sem identificação")
	}
	out.Manufacturer, out.Model, out.Firmware = b.Info.Manufacturer, b.Info.Model, b.Info.FirmwareVersion
	sv, e := services(d)
	if e != nil {
		return out, e
	}
	out.RecordingService, out.ReplayService = sv[nsRecording] != "", sv[nsReplay] != ""
	out.SearchService = sv[nsSearch] != ""
	if out.SearchService {
		var err error
		out.Archive, err = archiveWindow(d, sv[nsSearch])
		if err != nil {
			out.ArchiveWarning = "Resumo do gravador indisponível. Verifique o serviço e a permissão de leitura."
		}
	}
	out.Profiles, e = profiles(d, sv)
	return out, e
}
func streamURI(d DeviceConfig) (*url.URL, error) {
	if d.Video.Profile == "" {
		return nil, errors.New("execute inspect e escolha um perfil")
	}
	sv, e := services(d)
	if e != nil {
		return nil, e
	}
	ps, e := profiles(d, sv)
	if e != nil {
		return nil, e
	}
	for _, p := range ps {
		if p.Token != d.Video.Profile {
			continue
		}
		ns := nsMedia
		args := "<m:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></m:StreamSetup>"
		if p.Media == "Media2" {
			ns = nsMedia2
			args = "<m:Protocol>RTSP</m:Protocol>"
		}
		b, e := soap(d, sv[ns], ns, "GetStreamUri", args+"<m:ProfileToken>"+esc(p.Token)+"</m:ProfileToken>")
		if e != nil {
			continue
		}
		raw := b.URI
		if ns == nsMedia2 {
			raw = b.URI2
		}
		u, e := url.Parse(raw)
		if e != nil || u.Scheme != "rtsp" || u.User != nil || u.Fragment != "" || u.Opaque != "" || u.Path == "" {
			continue
		}
		if u.Port() == "" {
			u.Host = net.JoinHostPort(u.Hostname(), "554")
		}
		if u.Host != d.Address {
			return nil, errors.New("o destino RTSP retornado não coincide com o cadastro")
		}
		return u, nil
	}
	return nil, errors.New("sem RTSP válido para o perfil escolhido")
}

// Movimento relativo unitário. Sem ContinuousMove, presets ou autorização por HTTP.
func movePTZ(d DeviceConfig, move string, confirm bool) error {
	steps := map[string]string{
		"left": `<tt:PanTilt x="-0.05" y="0"/>`, "right": `<tt:PanTilt x="0.05" y="0"/>`,
		"up": `<tt:PanTilt x="0" y="0.05"/>`, "down": `<tt:PanTilt x="0" y="-0.05"/>`,
		"in": `<tt:Zoom x="0.05"/>`, "out": `<tt:Zoom x="-0.05"/>`, "stop": ""}
	step, ok := steps[move]
	if !ok || !d.Video.AllowPTZ || d.Video.Profile == "" || (!confirm && move != "stop") {
		return errors.New("PTZ local requer habilitação, perfil e confirmação do operador")
	}
	sv, e := services(d)
	if e != nil {
		return e
	}
	if sv[nsPTZ] == "" {
		return errors.New("serviço PTZ indisponível")
	}
	arg := "<m:ProfileToken>" + esc(d.Video.Profile) + "</m:ProfileToken>"
	if move == "stop" {
		b, err := soap(d, sv[nsPTZ], nsPTZ, "Stop", arg)
		if err != nil || b.Stopped == nil {
			return errors.New("parada não confirmada pelo serviço")
		}
		return nil
	}
	ps, e := profiles(d, sv)
	if e != nil {
		return e
	}
	for _, p := range ps {
		if p.Token == d.Video.Profile && p.PTZ {
			b, err := soap(d, sv[nsPTZ], nsPTZ, "RelativeMove", arg+"<m:Translation>"+step+"</m:Translation>")
			if err != nil || b.Moved == nil {
				return errors.New("movimento não confirmado pelo serviço")
			}
			return nil
		}
	}
	return errors.New("perfil sem PTZ")
}
