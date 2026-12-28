package main

// Arquivo de gravações: lê só a pasta local configurada (gravador próprio ou cópia homologada). Autorização própria
// (aud prime-archive), por canal e por trecho, conferida em CADA arquivo. ONVIF Profile G não é presumido: sem pasta
// homologada, a rota responde 501 e a nuvem mostra "gravação não homologada".
import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const maxSegment = 120 // segundos: limita quanto um arquivo pode passar da borda do trecho autorizado

var segmentRE = regexp.MustCompile(`^(\d{8}T\d{6}Z)_(\d{1,3})\.mp4$`)

type segment struct {
	Name  string    `json:"name"`
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
}

func parseSegment(name string) (segment, bool) {
	m := segmentRE.FindStringSubmatch(name)
	if m == nil {
		return segment{}, false
	}
	start, e := time.Parse("20060102T150405Z", m[1])
	n, _ := strconv.Atoi(m[2])
	if e != nil || n < 1 || n > maxSegment {
		return segment{}, false
	}
	return segment{name, start, start.Add(time.Duration(n) * time.Second)}, true
}
func scanArchive(dir, device string) []segment {
	if dir == "" || !uuidRE.MatchString(device) {
		return nil
	}
	items, e := os.ReadDir(filepath.Join(dir, device))
	if e != nil {
		return nil
	}
	var out []segment
	for _, i := range items {
		if s, ok := parseSegment(i.Name()); ok && i.Type().IsRegular() {
			out = append(out, s)
		}
	}
	sort.Slice(out, func(a, b int) bool { return out[a].Start.Before(out[b].Start) })
	return out
}

// ranges junta segmentos vizinhos (até 1 s de folga): o que faltar entre eles aparece como lacuna na nuvem.
func ranges(s []segment) []ArchiveRange {
	var out []ArchiveRange
	var from, until time.Time
	push := func() {
		if !from.IsZero() {
			out = append(out, ArchiveRange{from.Format(time.RFC3339), until.Format(time.RFC3339)})
		}
	}
	for _, x := range s {
		if from.IsZero() || x.Start.After(until.Add(time.Second)) {
			push()
			from, until = x.Start, x.End
		} else if x.End.After(until) {
			until = x.End
		}
	}
	push()
	return out
}

type sideClaims struct {
	Iss, Aud, Sub, Jti string
	Iat, Exp           int64
	PP                 struct {
		Path, From, Until, Mode, Code, Lease, Move string
		Seq                                        int64
	} `json:"pp"`
}

// authorizeSide valida assinatura, público e validade. Token de vídeo ao vivo não abre arquivo nem move câmera, e vice-versa.
func authorizeSide(raw, aud, path string, pub *rsa.PublicKey, now, maxAge int64) (sideClaims, bool) {
	var c sideClaims
	if !strings.HasPrefix(raw, "Bearer ") || len(raw) > 8192 || pub == nil {
		return c, false
	}
	parts := strings.Split(raw[7:], ".")
	if len(parts) != 3 {
		return c, false
	}
	decode := func(x string, d any) bool {
		b, e := base64.RawURLEncoding.DecodeString(x)
		return e == nil && json.Unmarshal(b, d) == nil
	}
	var h struct{ Alg, Kid, Typ string }
	if !decode(parts[0], &h) || h.Alg != "RS256" || h.Kid != "prime-media-v1" || h.Typ != "JWT" {
		return c, false
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	sig, e := base64.RawURLEncoding.DecodeString(parts[2])
	if e != nil || rsa.VerifyPKCS1v15(pub, crypto.SHA256, sum[:], sig) != nil || !decode(parts[1], &c) {
		return c, false
	}
	return c, c.Iss == "portaria-prime" && c.Aud == aud && c.Sub != "" && c.Jti != "" && c.Iat > 0 && c.Iat <= now+5 && c.Exp > now && c.Exp > c.Iat && c.Exp-c.Iat <= maxAge && c.PP.Path == path
}

func (p *relay) key(ctx context.Context, w http.ResponseWriter) *rsa.PublicKey {
	pub, err := p.keys.get(ctx)
	if err != nil {
		w.WriteHeader(503)
		return nil
	}
	return pub
}
func (p *relay) serveArchive(w http.ResponseWriter, r *http.Request) {
	path := strings.Split(strings.TrimPrefix(r.URL.Path, "/archive/"), "/")
	if len(path) != 3 || !uuidRE.MatchString(path[0]) || !uuidRE.MatchString(path[1]) {
		w.WriteHeader(403)
		return
	}
	id := path[0] + "/" + path[1]
	if _, ok := p.paths["prime/"+id]; !ok {
		w.WriteHeader(403)
		return
	}
	pub := p.key(r.Context(), w)
	if pub == nil {
		return
	}
	c, ok := authorizeSide(r.Header.Get("Authorization"), "prime-archive", id, pub, time.Now().Unix(), 60)
	from, e1 := time.Parse(time.RFC3339, c.PP.From)
	until, e2 := time.Parse(time.RFC3339, c.PP.Until)
	if !ok || e1 != nil || e2 != nil || !until.After(from) || until.Sub(from) > 30*time.Minute || (c.PP.Mode != "archive" && c.PP.Mode != "export") {
		w.WriteHeader(401)
		return
	}
	if p.archive == "" {
		w.WriteHeader(501)
		return
	}
	if path[2] == "index.json" {
		list := []segment{}
		for _, s := range scanArchive(p.archive, path[1]) {
			if s.Start.Before(until) && s.End.After(from) {
				list = append(list, s)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"from": from, "until": until, "mode": c.PP.Mode, "segments": list})
		return
	}
	s, ok := parseSegment(path[2])
	if !ok || !s.Start.Before(until) || !s.End.After(from) {
		w.WriteHeader(403) // fora do trecho autorizado, mesmo com o nome certo
		return
	}
	f, e := os.Open(filepath.Join(p.archive, path[1], s.Name))
	if e != nil {
		w.WriteHeader(404)
		return
	}
	defer f.Close()
	if c.PP.Mode == "export" {
		w.Header().Set("Content-Disposition", `attachment; filename="`+regexp.MustCompile(`[^A-Za-z0-9]`).ReplaceAllString(c.PP.Code, "")+"_"+s.Name+`"`)
	}
	w.Header().Set("Access-Control-Expose-Headers", "Content-Disposition")
	w.Header().Set("Content-Type", "video/mp4")
	http.ServeContent(w, r, s.Name, s.Start, f)
	log.Info("trecho de gravação entregue", "canal", path[1], "modo", c.PP.Mode)
}
