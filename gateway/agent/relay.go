package main

// Entrada HLS do túnel local. Valida o JWT da aplicação em CADA requisição, inclusive
// playlists e fragmentos. O MediaMTX recebe somente a credencial interna, nunca o JWT do cliente.
import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

type publicCache struct {
	mu       sync.Mutex
	endpoint string
	key      *rsa.PublicKey
	until    time.Time
}

func (c *publicCache) get(ctx context.Context) (*rsa.PublicKey, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.key != nil && time.Now().Before(c.until) {
		return c.key, nil
	}
	req, err := http.NewRequestWithContext(ctx, "GET", c.endpoint, nil)
	if err != nil {
		return nil, err
	}
	client := http.Client{Timeout: 6 * time.Second, CheckRedirect: noRedirect}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var v struct {
		Keys []struct{ Kty, Alg, Kid, Use, N, E string }
	}
	if res.StatusCode == 200 && json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&v) == nil {
		for _, key := range v.Keys {
			n, e := base64.RawURLEncoding.DecodeString(key.N)
			if e != nil || key.Alg != "RS256" || key.Use != "sig" || key.Kty != "RSA" || key.Kid != "prime-media-v1" || key.E != "AQAB" || len(n) > 1024 {
				continue
			}
			mod := new(big.Int).SetBytes(n)
			if mod.BitLen() < 2048 {
				continue
			}
			c.key = &rsa.PublicKey{N: mod, E: 65537}
			c.until = time.Now().Add(2 * time.Minute)
			return c.key, nil
		}
	}
	return nil, errors.New("chave de mídia indisponível")
}
func authorizeVideo(raw, path string, pub *rsa.PublicKey, now int64) bool {
	if !strings.HasPrefix(raw, "Bearer ") || len(raw) > 8192 || pub == nil {
		return false
	}
	parts := strings.Split(raw[7:], ".")
	if len(parts) != 3 {
		return false
	}
	var head struct{ Alg, Kid, Typ string }
	var claims struct {
		Iss, Aud, Sub, Jti string
		Iat, Exp, Nbf      int64
		Rights             []struct{ Action, Path string } `json:"mediamtx_permissions"`
	}
	decode := func(x string, d any) bool {
		b, e := base64.RawURLEncoding.DecodeString(x)
		return e == nil && json.Unmarshal(b, d) == nil
	}
	if !decode(parts[0], &head) || head.Alg != "RS256" || head.Kid != "prime-media-v1" || head.Typ != "JWT" {
		return false
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	sig, e := base64.RawURLEncoding.DecodeString(parts[2])
	if e != nil || rsa.VerifyPKCS1v15(pub, crypto.SHA256, sum[:], sig) != nil || !decode(parts[1], &claims) {
		return false
	}
	return claims.Iss == "portaria-prime" && claims.Aud == "prime-video" && claims.Sub != "" && claims.Jti != "" && claims.Iat > 0 && claims.Iat <= now+5 && claims.Nbf <= now && claims.Exp > now && claims.Exp > claims.Iat && claims.Exp-claims.Iat <= 60 && len(claims.Rights) == 1 && claims.Rights[0].Action == "read" && claims.Rights[0].Path == path
}

var hlsFile = regexp.MustCompile("^[A-Za-z0-9_-]{1,170}\\.(m3u8|mp4|m4s|ts)$")

type relay struct {
	cloud            string
	paths            map[string]json.RawMessage
	keys             *publicCache
	upstream, secret string
	archive          string
	motors           *ptzGuard
	client           *http.Client
}

func (p *relay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Vary", "Origin")
	if origin := r.Header.Get("Origin"); origin != "" && origin != p.cloud {
		w.WriteHeader(403)
		return
	}
	w.Header().Set("Access-Control-Allow-Origin", p.cloud)
	if r.Method == "OPTIONS" {
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Range")
		w.WriteHeader(204)
		return
	}
	if r.Method == "POST" && strings.HasPrefix(r.URL.Path, "/ptz/") {
		p.servePTZ(w, r)
		return
	}
	if r.Method != "GET" || r.URL.RawQuery != "" || r.URL.RawPath != "" || len(r.Header.Values("Authorization")) != 1 {
		w.WriteHeader(401)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/archive/") {
		p.serveArchive(w, r)
		return
	}
	path, file, ok := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	if !ok || path != "prime" {
		w.WriteHeader(403)
		return
	}
	cut := strings.LastIndexByte(file, '/')
	if cut < 0 || !hlsFile.MatchString(file[cut+1:]) {
		w.WriteHeader(403)
		return
	}
	path += "/" + file[:cut]
	if _, ok = p.paths[path]; !ok {
		w.WriteHeader(403)
		return
	}
	pub, err := p.keys.get(r.Context())
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if !authorizeVideo(r.Header.Get("Authorization"), path, pub, time.Now().Unix()) {
		w.WriteHeader(401)
		return
	}
	req, e := http.NewRequestWithContext(r.Context(), "GET", p.upstream+r.URL.Path, nil)
	if e != nil {
		w.WriteHeader(502)
		return
	}
	req.Header.Set("Authorization", "Bearer "+p.secret)
	if v := r.Header.Get("Range"); v != "" {
		req.Header.Set("Range", v)
	}
	res, e := p.client.Do(req)
	if e != nil {
		w.WriteHeader(502)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 && res.StatusCode != 206 {
		w.WriteHeader(502)
		return
	}
	for _, key := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"} {
		if value := res.Header.Get(key); value != "" {
			w.Header().Set(key, value)
		}
	}
	w.WriteHeader(res.StatusCode)
	io.Copy(w, res.Body)
}
// mediaPaths aceita só os canais do inventário e o fluxo de detalhe de quem o declarou.
func mediaPaths(c Config, st State, configured map[string]json.RawMessage) (map[string]json.RawMessage, error) {
	allowed := map[string]json.RawMessage{}
	add := func(path string) {
		if _, ok := configured[path]; ok {
			allowed[path] = nil
		}
	}
	for _, d := range c.Devices {
		if d.Video == nil {
			continue
		}
		path := "prime/" + st.TenantID + "/" + d.ID
		add(path)
		if d.Video.Detail != nil {
			add(path + "/hd")
		}
	}
	if len(allowed) == 0 || len(allowed) != len(configured) {
		return nil, errors.New("canais divergentes")
	}
	return allowed, nil
}

func serveMedia(c Config, st State, config string, port int) error {
	if port < 1024 || port > 65535 || !privateFile(config) {
		return errors.New("confira arquivo de mídia e porta local")
	}
	var v struct {
		HLSAddress, HLSCDNSecret, AuthJWTJWKS string
		Paths                                 map[string]json.RawMessage
	}
	raw, e := os.ReadFile(config)
	if e != nil || json.Unmarshal(raw, &v) != nil || len(v.HLSCDNSecret) < 48 || v.AuthJWTJWKS != st.Cloud+"/api/totem/media-jwks" {
		return errors.New("gere novamente a configuração de mídia")
	}
	host, _, e := net.SplitHostPort(v.HLSAddress)
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	if e != nil || host != "127.0.0.1" || addr == v.HLSAddress {
		return errors.New("confira listener interno")
	}
	dest, e := url.Parse("http://" + v.HLSAddress)
	if e != nil || dest.Host != v.HLSAddress {
		return errors.New("destino interno inválido")
	}
	allowed, e := mediaPaths(c, st, v.Paths)
	if e != nil {
		return e
	}
	p := &relay{archive: c.ArchiveDir, motors: newPTZGuard(c, st),
		cloud: st.Cloud, paths: allowed, keys: &publicCache{endpoint: v.AuthJWTJWKS}, upstream: dest.String(), secret: v.HLSCDNSecret, client: &http.Client{Timeout: 20 * time.Second, CheckRedirect: noRedirect, Transport: &http.Transport{Proxy: nil, MaxIdleConnsPerHost: 12}}}
	server := &http.Server{Addr: addr, Handler: p, ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 16384}
	log.Info("leitor HLS protegido iniciado", "porta", port)
	return server.ListenAndServe()
}
