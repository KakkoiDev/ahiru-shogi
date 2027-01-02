package main

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
)

func testEngine(t *testing.T) *engine {
	t.Helper()
	const path = "bin/fairy-stockfish"
	if _, err := os.Stat(path); err != nil {
		t.Fatal("run ./build-engine.sh first")
	}
	e := &engine{path: path}
	t.Cleanup(e.close)
	return e
}

func testApp(t *testing.T, data, login string) *app {
	t.Helper()
	a, err := newApp("bin/fairy-stockfish", data, login)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.close)
	return a
}

func TestPositionsAndRules(t *testing.T) {
	t.Parallel()
	e := testEngine(t)
	p, err := e.position("", nil)
	if err != nil || len(p.Legal) != 30 || p.Check {
		t.Fatalf("start: %+v %v", p, err)
	}
	for _, bad := range [][]string{{"2g2e"}, {"2g2f", "2g2f"}, {"quit"}, {"2g2f\nquit"}} {
		if _, err := e.position("", bad); !errors.Is(err, errIllegal) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	// A bishop trade leaves both with a bishop to drop; the next move is a check.
	p, err = e.position("", []string{"7g7f", "3c3d", "8h2b+", "3a2b"})
	if err != nil || !slices.Contains(p.Legal, "B*5e") || !strings.Contains(p.SFEN, " b Bb ") {
		t.Fatalf("hands: %+v %v", p, err)
	}
	p, err = e.position("", []string{"7g7f", "4c4d", "8h4d", "5a5b", "4d5c+"})
	if err != nil || !p.Check {
		t.Fatalf("check: %+v %v", p, err)
	}
}

// The handoff's whole move order is legal for both sides and ends in the castle it describes.
func TestAhiruOrder(t *testing.T) {
	t.Parallel()
	e := testEngine(t)
	b, err := files.ReadFile("static/steps.json")
	if err != nil {
		t.Fatal(err)
	}
	var steps map[string][]struct{ Move string }
	if err := json.Unmarshal(b, &steps); err != nil {
		t.Fatal(err)
	}
	// Both sides building it at once: sente's n-th move, then gote's n-th.
	var moves []string
	for i := range steps["sente"] {
		moves = append(moves, steps["sente"][i].Move, steps["gote"][i].Move)
	}
	p, err := e.position("", moves)
	if err != nil {
		t.Fatal(err)
	}
	board := strings.Fields(p.SFEN)[0]
	t.Log(board)
	for sq, piece := range map[string]byte{"5h": 'K', "6h": 'S', "4h": 'S', "7i": 'G', "3i": 'G', "2f": 'R', "9g": 'B',
		"5b": 'k', "4b": 's', "6b": 's', "3a": 'g', "7a": 'g', "8d": 'r', "1c": 'b'} {
		if got := at(board, sq); got != piece {
			t.Errorf("%s: %c, want %c", sq, got, piece)
		}
	}
}

// at reads a square such as 5h from an SFEN board without promoted pieces.
func at(board, sq string) byte {
	col := 9 - int(sq[0]-'0')
	for _, c := range []byte(strings.Split(board, "/")[sq[1]-'a']) {
		if c >= '1' && c <= '9' {
			if col -= int(c - '0'); col < 0 {
				return '.'
			}
		} else if col--; col < 0 {
			return c
		}
	}
	return '.'
}

func TestEngineRepliesAndAdvice(t *testing.T) {
	t.Parallel()
	e := testEngine(t)
	for name, l := range levels {
		m, err := e.reply([]string{"2g2f"}, l.skill, 50)
		if err != nil {
			t.Fatal(name, err)
		}
		if _, err := e.position("", []string{"2g2f", m}); err != nil {
			t.Errorf("%s played %s: %v", name, m, err)
		}
	}
	// Gote's bishop has just taken a promoted foothold by the rook: an edge-pawn push ignores it.
	a, err := e.advise([]string{"7g7f", "3c3d", "6i7h", "2b8h+"}, "9g9f", 400)
	if err != nil || a.Best != "7i8h" && a.Best != "7h8h" || a.Loss < 500 {
		t.Errorf("ignored threat: %+v %v", a, err)
	}
	// A killed engine comes back.
	_ = e.cmd.Process.Kill()
	_, _ = e.position("", nil)
	if _, err := e.position("", nil); err != nil {
		t.Error("no recovery:", err)
	}
}

func TestSignInAndRoutes(t *testing.T) {
	t.Parallel()
	h := testApp(t, t.TempDir(), "me@example").handler()
	do := func(method, path, login, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Tailscale-User-Login", login)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, c := range []struct {
		method, path, login, body string
		code                      int
	}{
		{"GET", "/", "", "", 403}, {"GET", "/", "other", "", 403}, {"POST", "/api/position", "other", "{}", 403},
		{"POST", "/api/games/new", "other", "{}", 403}, {"POST", "/api/games", "other", "{}", 403}, {"POST", "/api/record", "other", "{}", 403},
		{"POST", "/api/records", "other", "{}", 403}, {"GET", "/api/export", "other", "", 403}, {"GET", "/g/nothing", "other", "", 404},
		{"GET", "/index.html", "other", "", 403}, {"GET", "/app.js", "other", "", 200},
		{"GET", "/", "me@example", "", 200}, {"GET", "/steps.json", "me@example", "", 200},
		{"POST", "/api/position", "me@example", `{"moves":["2g2f"]}`, 200},
		{"POST", "/api/position", "me@example", `{"moves":["2g2e"]}`, 422},
		{"POST", "/api/position", "me@example", `nope`, 400},
	} {
		if w := do(c.method, c.path, c.login, c.body); w.Code != c.code {
			t.Errorf("%s %s as %q: %d, want %d", c.method, c.path, c.login, w.Code, c.code)
		}
	}
}

// The public page may add to the owner's history, and do nothing else. No other site, and no other person, may.
func TestPublicPageSaves(t *testing.T) {
	t.Parallel()
	a := testApp(t, t.TempDir(), "me@example.com")
	h := a.handler()
	do := func(method, path, origin, login, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://mac.example.ts.net"+path, strings.NewReader(body))
		r.Header.Set("Origin", origin)
		r.Header.Set("Sec-Fetch-Site", "cross-site")
		r.Header.Set("Tailscale-User-Login", login)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	const me, body = "me@example.com", `{"events":[{"id":"1","session":"s","kind":"friends","ev":"start","data":{}}]}`
	if w := do("OPTIONS", "/api/record", publicSite, me, ""); w.Code != 204 || w.Header().Get("Access-Control-Allow-Origin") != publicSite {
		t.Errorf("preflight: %d %v", w.Code, w.Header())
	}
	for _, x := range []struct{ method, path, origin, login string }{
		{"POST", "/api/record", "https://evil.example", me}, {"POST", "/api/record", publicSite, "other@example.com"}, {"POST", "/api/record", publicSite, ""},
		{"POST", "/api/records", publicSite, me}, {"POST", "/api/recorded/delete", publicSite, me}, {"POST", "/api/games/new", publicSite, me}, {"OPTIONS", "/api/records", publicSite, me},
	} {
		if w := do(x.method, x.path, x.origin, x.login, body); w.Code < 400 || w.Header().Get("Access-Control-Allow-Origin") == publicSite && x.path != "/api/record" {
			t.Errorf("%+v: %d %v", x, w.Code, w.Header())
		}
	}
	if n := len(a.records.all()); n != 0 {
		t.Fatalf("%d events were saved by others", n)
	}
	for range 2 { // sent twice, kept once
		if w := do("POST", "/api/record", publicSite, me, body); w.Code != 200 || w.Header().Get("Access-Control-Allow-Origin") != publicSite {
			t.Fatalf("save: %d %s", w.Code, w.Body)
		}
	}
	if n := len(a.records.all()); n != 1 {
		t.Errorf("%d events, want 1", n)
	}
}
