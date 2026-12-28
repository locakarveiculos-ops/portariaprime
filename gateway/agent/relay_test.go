package main

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestReaderScope(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	path := "prime/" + fixtureState().TenantID + "/" + fixtureCam().ID
	now := time.Now().Unix()
	part := func(v any) string {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return base64.RawURLEncoding.EncodeToString(b)
	}
	token := func(alg string, overrides map[string]any) string {
		h := part(map[string]string{"typ": "JWT", "alg": alg, "kid": "prime-media-v1"})
		claims := map[string]any{"iss": "portaria-prime", "aud": "prime-video", "iat": now, "exp": now + 60, "sub": "porteiro", "jti": "sessao", "mediamtx_permissions": []map[string]string{{"action": "read", "path": path}}}
		for k, v := range overrides {
			claims[k] = v
		}
		data := h + "." + part(claims)
		sum := sha256.Sum256([]byte(data))
		sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
		if err != nil {
			t.Fatal(err)
		}
		return "Bearer " + data + "." + base64.RawURLEncoding.EncodeToString(sig)
	}
	valid := token("RS256", nil)
	if !authorizeVideo(valid, path, &key.PublicKey, now) || authorizeVideo(valid, path, &key.PublicKey, now+60) || authorizeVideo(valid, path+"2", &key.PublicKey, now) || authorizeVideo(token("RS512", nil), path, &key.PublicKey, now) {
		t.Fatal("assinatura, escopo ou limite temporal")
	}
	for k, v := range map[string]any{"sub": "", "jti": "", "iss": "outro", "aud": "outro", "exp": now + 61, "nbf": now + 1, "iat": now + 8, "mediamtx_permissions": []map[string]string{{"action": "publish", "path": path}}} {
		if authorizeVideo(token("RS256", map[string]any{k: v}), path, &key.PublicKey, now) {
			t.Errorf("permitiu %s", k)
		}
	}
	var calls atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer local" || r.Header.Get("Cookie") != "" || r.Header.Get("Range") != "bytes=1-2" || r.URL.Path != "/"+path+"/video1_seg1.mp4" {
			t.Error("encaminhamento de credenciais ou caminho incorreto")
		}
		w.Header().Set("Set-Cookie", "secret=interno")
		w.WriteHeader(206)
		w.Write([]byte("ok"))
	}))
	defer up.Close()
	p := &relay{cloud: fixtureState().Cloud, paths: map[string]json.RawMessage{path: nil}, keys: &publicCache{key: &key.PublicKey, until: time.Now().Add(time.Minute)}, upstream: up.URL, secret: "local", client: up.Client()}
	hit := func(method, url, auth, origin string, status int) {
		t.Helper()
		req := httptest.NewRequest(method, url, nil)
		req.Header.Set("Origin", origin)
		req.Header.Set("Cookie", "teste=interno")
		req.Header.Set("Range", "bytes=1-2")
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		w := httptest.NewRecorder()
		p.ServeHTTP(w, req)
		if w.Code != status || w.Header().Get("Cache-Control") != "private, no-store" || w.Header().Get("Set-Cookie") != "" {
			t.Errorf("%s %s: %d", method, url, w.Code)
		}
	}
	u := "/" + path + "/video1_seg1.mp4"
	hit("OPTIONS", u, "", p.cloud, 204)
	hit("GET", u, valid, "https://fora.invalid", 403)
	hit("GET", u, "", p.cloud, 401)
	hit("GET", u+"?teste=1", valid, p.cloud, 401)
	hit("GET", "/prime/outro/"+fixtureCam().ID+"/index.m3u8", valid, p.cloud, 403)
	hit("GET", "/"+path+"/nao.txt", valid, p.cloud, 403)
	hit("GET", u, valid, p.cloud, 206)
	if calls.Load() != 1 {
		t.Fatal("acesso indevido à mídia interna")
	}
}
