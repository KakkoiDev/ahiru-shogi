package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A whole game through the web: the owner by account, the guest only with the link.
func TestGameWithAGuest(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	a := testApp(t, dir, "me@example")
	h := a.handler()
	do := func(login, path string, body map[string]any) (int, gameView) {
		b, _ := json.Marshal(body)
		r := httptest.NewRequest("POST", path, strings.NewReader(string(b)))
		r.Header.Set("Tailscale-User-Login", login)
		r.Header.Set("Tailscale-User-Name", "Name of "+login)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var v gameView
		_ = json.Unmarshal(w.Body.Bytes(), &v)
		return w.Code, v
	}
	const me, friend = "me@example", "friend@example"
	_, made := do(me, "/api/games/new", map[string]any{"side": "gote"})
	id := made.ID
	_, v := do(me, "/api/game/watch", map[string]any{"id": id, "since": -1})
	token := v.Token
	if v.You != "gote" || v.Joined || len(token) < 20 {
		t.Fatalf("new game: %+v", v)
	}
	// The id alone is not a key, and neither is another link.
	for _, body := range []map[string]any{{"id": id}, {"token": "x"}, {}} {
		if code, _ := do(friend, "/api/game/watch", body); code != 404 {
			t.Errorf("%v: %d", body, code)
		}
	}
	code, v := do(friend, "/api/game/watch", map[string]any{"token": token, "since": -1})
	if code != 200 || v.You != "sente" || v.Token != "" || !v.Joined || v.Position == nil {
		t.Fatalf("guest: %d %+v", code, v)
	}
	play := func(login, move string, ply, want int) gameView {
		t.Helper()
		body := map[string]any{"token": token, "move": move, "ply": ply}
		if login == me {
			body = map[string]any{"id": id, "move": move, "ply": ply}
		}
		code, v := do(login, "/api/game/move", body)
		if code != want {
			t.Fatalf("%s %s: %d, want %d", login, move, code, want)
		}
		return v
	}
	play(me, "3c3d", 0, 409)     // not your turn
	play(friend, "2g2d", 0, 422) // not a shogi move
	play(friend, "7g7f", 0, 200)
	play(friend, "2g2f", 0, 409) // the same turn twice
	play(me, "3c3d", 1, 200)
	_, v = do(me, "/api/game/watch", map[string]any{"id": id, "since": -1})
	if v.Opponent != "Name of friend@example" || len(v.Moves) != 2 || !v.Here {
		t.Fatalf("owner sees %+v", v)
	}
	// After a restart the game is still there.
	h = testApp(t, dir, "me@example").handler()
	play(friend, "8h2b+", 2, 200)
	code, v = do(me, "/api/game/resign", map[string]any{"id": id})
	if code != 200 || v.Winner != "sente" || v.Reason != "resign" || v.Ended == nil {
		t.Fatalf("resign: %d %+v", code, v)
	}
	play(me, "3a2b", 3, 409)
	info, err := os.Stat(filepath.Join(dir, "games", id+".json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("the game file: %v %v", info, err)
	}
	r := httptest.NewRequest("GET", "/api/export", nil)
	r.Header.Set("Tailscale-User-Login", me)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), "8h2b+") || strings.Contains(w.Body.String(), token) {
		t.Error("the export lacks the game or holds its link")
	}
}

func playAll(t *testing.T, g *games, x *game, moves string) gameView {
	t.Helper()
	var v gameView
	for i, m := range strings.Fields(moves) {
		var err error
		if v, err = g.move(x, x.turn(), m, i); err != nil {
			t.Fatalf("%d %s: %v", i, m, err)
		}
	}
	return v
}

func TestGameEndings(t *testing.T) {
	t.Parallel()
	g := testApp(t, t.TempDir(), "").games
	for _, c := range []struct{ name, moves, winner, reason string }{
		{"mate", "5g5f 9a9b 6i6h 7a6b 2h5h 6a7b 5f5e 3c3d 9g9f 3a4b 8h9g 9c9d 4g4f 5c5d 9g4b+ 5a4b 5e5d 8a9c 4i4h B*3f 3g3f 2b7g 5d5c+ 4b3c 8i7g 6b5c 2i3g 3c4d B*2b 2a3c 4f4e", "sente", "mate"},
		{"repetition", strings.Repeat("2h3h 8b7b 3h2h 7b8b ", 3), "", "repetition"},
		{"open", "2g2f 8c8d", "", ""},
	} {
		x, err := g.create("sente")
		if err != nil {
			t.Fatal(err)
		}
		v := playAll(t, g, x, c.moves)
		if v.Winner != c.winner || v.Reason != c.reason || (v.Ended != nil) != (c.reason != "") {
			t.Errorf("%s: %q %q", c.name, v.Winner, v.Reason)
		}
	}
	// Perpetual check, on made-up positions: sente (the odd plies) checks every time.
	x := &game{}
	for i := range 13 {
		x.plies = append(x.plies, position{SFEN: string(rune('a'+i%4)) + " 1", Check: i%2 == 1, Legal: []string{"x"}})
		if i > 0 {
			x.Moves = append(x.Moves, "x")
		}
	}
	if w, r := x.result(); w != "gote" || r != "perpetual" {
		t.Errorf("perpetual: %q %q", w, r)
	}
}

func TestWatchWaitsForTheOtherMove(t *testing.T) {
	t.Parallel()
	g := testApp(t, t.TempDir(), "").games
	x, _ := g.create("gote")
	v, err := g.watch(context.Background(), x, "gote", "", -1)
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan gameView)
	go func() {
		for since := v.Rev; ; {
			v, _ := g.watch(context.Background(), x, "gote", "", since)
			if since = v.Rev; len(v.Moves) > 0 {
				got <- v
				return
			}
		}
	}()
	time.Sleep(100 * time.Millisecond)
	if _, err := g.move(x, "sente", "2g2f", 0); err != nil {
		t.Fatal(err)
	}
	select {
	case <-got:
	case <-time.After(3 * time.Second):
		t.Fatal("the move did not arrive")
	}
}

func TestRecordsLast(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	r, err := openRecords(dir)
	if err != nil {
		t.Fatal(err)
	}
	e := event{ID: "1", Session: "s", Kind: "mate", Ev: "start", Data: json.RawMessage(`{"puzzle":1}`)}
	f := e
	f.ID, f.Ev = "2", "move"
	if err := errors.Join(r.add([]event{e}), r.add([]event{e, f, f})); err != nil || len(r.all()) != 2 {
		t.Fatal("sent twice, kept twice:", r.all(), err)
	}
	if r.add([]event{{ID: "3"}}) == nil {
		t.Error("took an event without a session")
	}
	// A line cut short by a crash does not harm what is around it.
	w, _ := os.OpenFile(filepath.Join(dir, "records.jsonl"), os.O_APPEND|os.O_WRONLY, 0)
	_, _ = w.WriteString(`{"id":"9","sess`)
	w.Close()
	r, err = openRecords(dir)
	if err != nil || len(r.all()) != 2 {
		t.Fatal(r.all(), err)
	}
	f.ID = "4"
	if err := r.add([]event{f}); err != nil {
		t.Fatal(err)
	}
	if r, err = openRecords(dir); err != nil || len(r.all()) != 3 || string(r.all()[0].Data) != `{"puzzle":1}` {
		t.Fatal(r.all(), err)
	}
}
