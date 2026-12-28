package main

// Comandos de acesso físico só no simulador. O vídeo sob demanda e o PTZ local ficam em video.go. Estado
// medido localmente (sonda RTSP); credenciais ficam no arquivo de configuração local e NUNCA são enviadas.
// Nenhum protocolo de fechadura/controladora é presumido: driver não homologado responde "failed".

import (
	"bufio"
	"encoding/xml"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"time"
)

type DeviceConfig struct {
	Video        *VideoConfig `json:"video,omitempty"`
	ID           string       `json:"id"`
	Name         string       `json:"name"`
	DeviceType   string       `json:"device_type"`
	Driver       string       `json:"driver"` // simulator | onvif | rtsp
	Capabilities []string     `json:"capabilities"`
	HasSensor    bool         `json:"has_physical_sensor"`
	Address      string       `json:"address,omitempty"` // host:porta (RTSP 554)
	Vendor       string       `json:"vendor,omitempty"`
	Model        string       `json:"model,omitempty"`
	Firmware     string       `json:"firmware,omitempty"`
	Username     string       `json:"username,omitempty"` // local; nunca reportado
	Password     string       `json:"password,omitempty"` // local; nunca reportado
}

// Report monta o inventário enviado à nuvem (sem endereço nem credenciais).
func Report(devs []DeviceConfig, probe func(addr string) bool) []DeviceReport {
	out := make([]DeviceReport, 0, len(devs))
	cache := map[string]bool{}
	for _, d := range devs {
		state := "online"
		if d.Driver != "simulator" {
			state = "offline"
			if _, ok := cache[d.Address]; !ok && d.Address != "" {
				cache[d.Address] = probe(d.Address)
			}
			if cache[d.Address] {
				state = "online"
			}
		}
		out = append(out, DeviceReport{ID: d.ID, Name: d.Name, DeviceType: d.DeviceType, Driver: d.Driver, Capabilities: d.Capabilities,
			HasSensor: d.HasSensor && d.Driver == "simulator", State: state, Vendor: d.Vendor, Model: d.Model, Firmware: d.Firmware})
	}
	return out
}

// Execute: simulador confirma (fisicamente só se declarado com sensor); qualquer outro driver recusa.
func Execute(devs []DeviceConfig, c Command) (result, detail string) {
	for _, d := range devs {
		if d.ID != c.DeviceID {
			continue
		}
		if d.Driver != "simulator" || !c.Simulated {
			return "failed", "driver não homologado para comando"
		}
		ok := false
		for _, cap := range d.Capabilities {
			ok = ok || cap == c.Action
		}
		if !ok {
			return "failed", "ação não suportada"
		}
		if c.Action == "pulse_open" && d.HasSensor {
			return "physically_confirmed", "simulador: sensor confirmou"
		}
		return "acknowledged", "simulador: recebido"
	}
	return "failed", "dispositivo desconhecido"
}

// ProbeRTSP: conexão TCP + OPTIONS sem credencial. Só diz se há um servidor RTSP respondendo (online/offline).
func ProbeRTSP(addr string, timeout time.Duration) bool {
	conn, err := net.DialTimeout("tcp", addr, timeout)
	if err != nil {
		return false
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(timeout))
	fmt.Fprintf(conn, "OPTIONS rtsp://%s/ RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: pp-gateway/%s\r\n\r\n", addr, Version)
	line, err := bufio.NewReader(conn).ReadString('\n')
	return err == nil && strings.HasPrefix(line, "RTSP/1.0")
}

// ONVIF WS-Discovery (Probe multicast 239.255.255.250:3702). Só em redes permitidas pela configuração; devolve
// endereço de serviço e escopos (fabricante/modelo quando o equipamento informa). Não autentica nem altera nada.
const wsProbe = `<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>uuid:%s</w:MessageID><w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`

type Discovered struct {
	XAddrs string
	Scopes []string
	IP     string
}

func ParseProbeMatch(b []byte) (Discovered, error) {
	var env struct {
		Body struct {
			Matches struct {
				Match []struct {
					XAddrs string `xml:"XAddrs"`
					Scopes string `xml:"Scopes"`
				} `xml:"ProbeMatch"`
			} `xml:"ProbeMatches"`
		} `xml:"Body"`
	}
	if err := xml.Unmarshal(b, &env); err != nil || len(env.Body.Matches.Match) == 0 {
		return Discovered{}, fmt.Errorf("resposta ONVIF inválida")
	}
	m := env.Body.Matches.Match[0]
	return Discovered{XAddrs: strings.TrimSpace(m.XAddrs), Scopes: strings.Fields(m.Scopes)}, nil
}

// Allowed: o IP precisa estar em uma das redes autorizadas (sem varredura fora delas).
func Allowed(ip string, cidrs []string) bool {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return false
	}
	for _, c := range cidrs {
		if p, err := netip.ParsePrefix(c); err == nil && p.Contains(a) {
			return true
		}
	}
	return false
}

func DiscoverONVIF(cidrs []string, wait time.Duration, msgID string) ([]Discovered, error) {
	if len(cidrs) == 0 {
		return nil, fmt.Errorf("descoberta exige redes autorizadas")
	}
	conn, err := net.ListenPacket("udp4", ":0")
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	dst := &net.UDPAddr{IP: net.IPv4(239, 255, 255, 250), Port: 3702}
	if _, err := conn.WriteTo([]byte(fmt.Sprintf(wsProbe, msgID)), dst); err != nil {
		return nil, err
	}
	conn.SetReadDeadline(time.Now().Add(wait))
	var out []Discovered
	buf := make([]byte, 64*1024)
	for {
		n, from, err := conn.ReadFrom(buf)
		if err != nil {
			break
		}
		ip := from.(*net.UDPAddr).IP.String()
		if !Allowed(ip, cidrs) {
			continue
		}
		if d, err := ParseProbeMatch(buf[:n]); err == nil {
			d.IP = ip
			out = append(out, d)
		}
	}
	return out, nil
}
