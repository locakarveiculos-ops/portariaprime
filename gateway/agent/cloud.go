package main

// Cliente da nuvem (sempre conexão de SAÍDA; nada é aberto na rede do condomínio). Erros classificados:
// 401 = credencial revogada (para); 4xx = recusa definitiva daquele item; 5xx/rede = transitório (backoff).

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

var (
	errRevoked   = errors.New("gateway revogado")
	errPermanent = errors.New("recusa definitiva")
	errMissing   = fmt.Errorf("%w: rota ausente", errPermanent)
)

type Cloud struct {
	Base   string
	HTTP   *http.Client
	Secret string
}

type DeviceReport struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	DeviceType   string   `json:"device_type"`
	Driver       string   `json:"driver"`
	Capabilities []string `json:"capabilities"`
	HasSensor    bool     `json:"has_physical_sensor"`
	State        string   `json:"state"`
	Vendor       string   `json:"vendor,omitempty"`
	Model        string   `json:"model,omitempty"`
	Firmware     string   `json:"firmware,omitempty"`
}

type HeartbeatResp struct {
	GatewayID string    `json:"gatewayId"`
	Suspended bool      `json:"suspended"`
	Commands  []Command `json:"commands"`
}

func (c *Cloud) post(path string, body any, out any) error {
	b, _ := json.Marshal(body)
	req, err := http.NewRequest(http.MethodPost, c.Base+"/api/totem/"+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "pp-gateway/"+Version)
	if c.Secret != "" {
		req.Header.Set("X-Gateway-Secret", c.Secret)
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("rede: %w", err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	switch {
	case res.StatusCode == 401:
		return errRevoked
	case res.StatusCode == 404:
		return errMissing
	case res.StatusCode >= 400 && res.StatusCode < 500 && res.StatusCode != 429:
		return fmt.Errorf("%w: HTTP %d", errPermanent, res.StatusCode)
	case res.StatusCode >= 300:
		return fmt.Errorf("transitório: HTTP %d", res.StatusCode)
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}

func (c *Cloud) Pair(code, version string) (id, secret, pub, tenant string, err error) {
	var r struct {
		TenantID         string `json:"tenantId"`
		GatewaySecret    string `json:"gatewaySecret"`
		GatewayID        string `json:"gatewayId"`
		CommandPublicKey string `json:"commandPublicKey"`
	}
	if err = c.post("gateway-pair", map[string]string{"code": code, "agentVersion": version}, &r); err != nil {
		return
	}
	return r.GatewayID, r.GatewaySecret, r.CommandPublicKey, r.TenantID, nil
}

func (c *Cloud) Heartbeat(devices []DeviceReport) (HeartbeatResp, error) {
	var r HeartbeatResp
	err := c.post("gateway-heartbeat", map[string]any{"clock": time.Now().UTC().Format(time.RFC3339Nano), "devices": devices}, &r)
	return r, err
}

type DeviceTelemetry struct {
	ID          string         `json:"id"`
	Source      string         `json:"source,omitempty"`
	RTSP        *bool          `json:"rtsp_ok,omitempty"`
	DecodedAt   string         `json:"decoded_at,omitempty"`
	FrozenSince string         `json:"frozen_since,omitempty"`
	LatencyMS   *int           `json:"latency_ms,omitempty"`
	Power       string         `json:"power,omitempty"`
	Battery     *int           `json:"battery_pct,omitempty"`
	Storage     *int           `json:"storage_pct,omitempty"`
	Detail      bool           `json:"detail,omitempty"`
	Archive     []ArchiveRange `json:"archive,omitempty"`
}
type ArchiveRange struct {
	From  string `json:"from"`
	Until string `json:"until"`
}
type SyncReq struct {
	Telemetry []DeviceTelemetry `json:"telemetry"`
	Events    []json.RawMessage `json:"events"`
	Dials     []DialResult      `json:"dials"`
}
type SyncResp struct {
	Suspended bool   `json:"suspended"`
	Dials     []Dial `json:"dials"`
}

func (c *Cloud) Sync(r SyncReq) (SyncResp, error) {
	var out SyncResp
	err := c.post("gateway-sync", r, &out)
	return out, err
}
func (c *Cloud) Rotate(newHash string) error {
	return c.post("gateway-rotate", map[string]string{"newHash": newHash}, nil)
}

// SendResult: status da nuvem 'rejected_*' (comando desconhecido, nonce, replay) é definitivo para o item, NÃO revogação.
func (c *Cloud) SendResult(r Result) error {
	var out struct {
		Status string `json:"status"`
	}
	if err := c.post("gateway-result", r, &out); err != nil {
		return err
	}
	if len(out.Status) > 9 && out.Status[:9] == "rejected_" {
		return fmt.Errorf("%w: %s", errPermanent, out.Status)
	}
	return nil
}
