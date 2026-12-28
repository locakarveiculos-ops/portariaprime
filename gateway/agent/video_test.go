package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func fixtureCam() DeviceConfig {
	return DeviceConfig{
		ID: "11111111-1111-4111-8111-111111111111", Driver: "rtsp", DeviceType: "nvr", Name: "DVR 1 · Canal 1", Vendor: "Intelbras", Model: "TESTE", Firmware: "1", Address: "192.168.10.11:554", Capabilities: []string{"stream"}, Username: "porteiro", Password: "a@b/c:d?e#&", Video: &VideoConfig{Mode: "intelbras", Channel: 1, Subtype: 1},
	}
}
func fixtureState() State {
	return State{TenantID: "22222222-2222-4222-8222-222222222222", GatewayID: "33333333-3333-4333-8333-333333333333", Cloud: "https://teste.invalid", Secret: "LAB"}
}
func TestDVRPrivatePaths(t *testing.T) {
	a, b := fixtureCam(), fixtureCam()
	b.ID = "44444444-4444-4444-8444-444444444444"
	b.Video.Channel = 2
	st := fixtureState()
	cfg := Config{Cloud: st.Cloud, Devices: []DeviceConfig{a, b}}
	cfg.Discovery.AllowedCIDRs = []string{"192.168.10.11/32"}
	dir := t.TempDir()
	os.Chmod(dir, 0700)
	p := filepath.Join(dir, "config.json")
	if err := writeAtomic(p, cfg); err != nil {
		t.Fatal(err)
	}
	if _, e := loadConfig(p); e != nil {
		t.Fatal(e)
	}
	out, e := mediaConfig(cfg, st, 18099)
	if e != nil {
		t.Fatal(e)
	}
	paths := out["paths"].(map[string]any)
	if len(paths) != 2 || out["authMethod"] != "jwt" || out["hlsAddress"] != "127.0.0.1:18099" || out["rtsp"] != false {
		t.Fatal("exposição indevida")
	}
	for i, d := range cfg.Devices {
		item := paths["prime/"+st.TenantID+"/"+d.ID].(map[string]any)
		u, e := url.Parse(item["source"].(string))
		if e != nil {
			t.Fatal("URL")
		}
		pass, _ := u.User.Password()
		if pass != d.Password || u.Host != d.Address || u.Path != "/cam/realmonitor" || u.RawQuery != fmt.Sprintf("channel=%d&subtype=1", i+1) || item["record"] != false {
			t.Fatal("destino divergente")
		}
	}
	dst := filepath.Join(dir, "video.yml")
	if e := writePrivate(dst, out); e != nil || !privateFile(dst) {
		t.Fatal("arquivo de vídeo")
	}
	n := 0
	arr := Report(cfg.Devices, func(s string) bool { n++; return true })
	raw, _ := json.Marshal(arr)
	if n != 1 || strings.Contains(string(raw), "porteiro") || strings.Contains(string(raw), "192.168") || strings.Contains(string(raw), "video") {
		t.Fatal("sonda ou inventário indevido")
	}
	b.Video.Channel = 1
	if _, e = mediaConfig(cfg, st, 18099); e == nil {
		t.Fatal("fonte duplicada")
	}
	st.TenantID = ""
	if _, e = mediaConfig(cfg, st, 18099); e == nil {
		t.Fatal("sem vínculo")
	}
	os.Chmod(p, 0644)
	if _, e := loadConfig(p); e == nil {
		t.Fatal("configuração legível por terceiros")
	}
}
func TestVideoDeny(t *testing.T) {
	p := filepath.Join(t.TempDir(), "c.json")
	for _, addr := range []string{"192.168.50.10:554", "127.0.0.1:80", "169.254.169.254:80", "example.invalid:554", "192.168.10.11:0"} {
		d := fixtureCam()
		d.Address = addr
		c := Config{Cloud: fixtureState().Cloud, Devices: []DeviceConfig{d}}
		c.Discovery.AllowedCIDRs = []string{"192.168.10.11/32"}
		writeAtomic(p, c)
		if _, e := loadConfig(p); e == nil {
			t.Fatal(addr)
		}
	}
	for _, x := range []string{"//other", "/abc#frag", "rtsp://m", "/a%0d%0a"} {
		d := fixtureCam()
		d.Video = &VideoConfig{Mode: "rtsp", Path: x}
		if _, e := manualSource(d); e == nil {
			t.Fatal(x)
		}
	}
	for _, x := range []string{"http://localhost.invalid", "http://127.0.0.1.evil.invalid", "https://x@y", "https://a/test"} {
		if originOK(x) {
			t.Fatal(x)
		}
	}
}

func TestONVIFMediaAndMovement(t *testing.T) {
	for _, ns := range []string{nsMedia, nsMedia2} {
		t.Run(ns, func(t *testing.T) {
			d := fixtureCam()
			d.Address = "127.0.0.1:554"
			d.Driver = "onvif"
			d.Video = &VideoConfig{Mode: "onvif", Profile: "p1"}
			var moved, stop atomic.Int32
			var bad atomic.Bool
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, _ := io.ReadAll(r.Body)
				s := string(b)
				if strings.Contains(s, d.Password) || !strings.Contains(s, "#PasswordDigest") || !strings.Contains(s, "<w:Nonce ") {
					t.Error("UsernameToken inválido")
				}
				res := ""
				switch {
				case strings.Contains(s, "<m:GetServices>"):
					for _, n := range []string{ns, nsPTZ, nsRecording, nsReplay, nsSearch} {
						res += "<Service><Namespace>" + n + "</Namespace><XAddr>http://" + r.Host + "/svc</XAddr></Service>"
					}
					res = "<GetServicesResponse>" + res + "</GetServicesResponse>"
				case strings.Contains(s, "<m:GetDeviceInformation>"):
					res = "<GetDeviceInformationResponse><Manufacturer>Lab</Manufacturer><Model>Model</Model><FirmwareVersion>v1</FirmwareVersion></GetDeviceInformationResponse>"
				case strings.Contains(s, "<m:GetRecordingSummary>"):
					res = "<GetRecordingSummaryResponse><Summary><DataFrom>2026-12-20T00:00:00-03:00</DataFrom><DataUntil>2026-12-21T00:00:00Z</DataUntil><NumberRecordings>4</NumberRecordings></Summary></GetRecordingSummaryResponse>"
				case strings.Contains(s, "<m:GetProfiles>"):
					extra := "<VideoEncoderConfiguration><Encoding>H264</Encoding></VideoEncoderConfiguration><PTZConfiguration/>"
					if ns == nsMedia2 {
						extra = "<Configurations><VideoEncoder><Encoding>H264</Encoding></VideoEncoder><PTZ/></Configurations>"
					}
					res = `<GetProfilesResponse><Profiles token="p1"><Name>canal</Name>` + extra + "</Profiles></GetProfilesResponse>"
				case strings.Contains(s, "<m:GetStreamUri>"):
					host := "127.0.0.1"
					if bad.Load() {
						host = "10.0.0.2"
					}
					x := "<Uri>rtsp://" + host + "/cam/1</Uri>"
					if ns == nsMedia {
						x = "<MediaUri>" + x + "</MediaUri>"
					}
					res = "<GetStreamUriResponse>" + x + "</GetStreamUriResponse>"
				case strings.Contains(s, "<m:RelativeMove>"):
					moved.Add(1)
					res = "<RelativeMoveResponse/>"
				case strings.Contains(s, "<m:Stop>"):
					stop.Add(1)
					res = "<StopResponse/>"
				default:
					w.WriteHeader(400)
					return
				}
				fmt.Fprint(w, `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>`+res+"</s:Body></s:Envelope>")
			}))
			defer srv.Close()
			d.Video.Service = srv.URL + "/onvif/device_service"
			rep, e := inspectONVIF(d)
			if e != nil || len(rep.Profiles) != 1 || rep.Profiles[0].Encoding != "H264" || rep.Firmware != "v1" || !rep.ReplayService || !rep.RecordingService || !rep.SearchService || rep.Archive == nil || rep.Archive.Count != 4 || rep.Archive.FromUTC != "2026-12-20T03:00:00Z" {
				t.Fatalf("inspect: %+v %v", rep, e)
			}
			u, e := streamURI(d)
			if e != nil || u.Host != d.Address || u.Path != "/cam/1" {
				t.Fatal("perfil", e)
			}
			bad.Store(true)
			if _, e := streamURI(d); e == nil {
				t.Fatal("host externo")
			}
			if movePTZ(d, "left", true) == nil {
				t.Fatal("PTZ não autorizado")
			}
			d.Video.AllowPTZ = true
			if movePTZ(d, "left", false) == nil || movePTZ(d, "start", true) == nil || moved.Load() != 0 {
				t.Fatal("movimento sem confirmação")
			}
			if movePTZ(d, "left", true) != nil || movePTZ(d, "stop", false) != nil || moved.Load() != 1 || stop.Load() != 1 {
				t.Fatal("comandos PTZ")
			}
			if _, e := soap(d, "http://10.0.0.8/other", ns, "GetProfiles", ""); e == nil {
				t.Fatal("origem divergente")
			}
		})
	}
}

func TestRecorderRejectsInvalidWindow(t *testing.T) {
	d := fixtureCam()
	d.Video = &VideoConfig{Mode: "onvif"}
	for _, s := range []string{"", "<NumberRecordings>-1</NumberRecordings>", "<NumberRecordings>1</NumberRecordings><DataFrom>2026-12-21T00:00:00Z</DataFrom><DataUntil>2026-12-20T00:00:00Z</DataUntil>", "<NumberRecordings>0</NumberRecordings>"} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprintf(w, "<Envelope><Body><GetRecordingSummaryResponse><Summary>%s</Summary></GetRecordingSummaryResponse></Body></Envelope>", s)
		}))
		d.Address = "127.0.0.1:554"
		d.Video.Service = srv.URL + "/onvif/device_service"
		view, err := archiveWindow(d, srv.URL+"/search")
		srv.Close()
		if strings.Contains(s, ">0<") {
			if err != nil || view.Count != 0 || view.FromUTC != "" {
				t.Fatal("gravador vazio")
			}
		} else if err == nil || view != nil {
			t.Fatal("intervalo de gravação inválido aceito")
		}
	}
}

func TestUnresolvedONVIFIsIsolated(t *testing.T) {
	st := fixtureState()
	a, b := fixtureCam(), fixtureCam()
	b.ID = "55555555-5555-4555-8555-555555555555"
	b.Driver = "onvif"
	b.Video = &VideoConfig{Mode: "onvif", Service: "https://192.168.10.11/onvif/device_service"}
	c := Config{Cloud: st.Cloud, Devices: []DeviceConfig{a, b}}
	m, err := mediaConfig(c, st, 18888)
	if err != nil {
		t.Fatal(err)
	}
	paths := m["paths"].(map[string]any)
	if len(paths) != 1 || paths["prime/"+st.TenantID+"/"+a.ID] == nil {
		t.Fatal("canal válido indisponível")
	}
	c.Devices = []DeviceConfig{b}
	if _, e := mediaConfig(c, st, 18888); e == nil {
		t.Fatal("arquivo sem fontes habilitadas")
	}
}
