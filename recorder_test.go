package main

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

func TestRecorder(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	g := testApp(t, dir, "").recorder
	game := recorded{ID: "aaaabbbbcccc", By: "page", Opponent: " Ken ", Side: "sente", Date: "2027-01-02", Moves: []string{"7g7f", "3c3d", "6i7h", "2b8h+", "9g9f"}}
	for name, bad := range map[string]func(*recorded){
		"no moves": func(x *recorded) { x.Moves = nil }, "side": func(x *recorded) { x.Side = "both" }, "date": func(x *recorded) { x.Date = "today" },
		"gone": func(x *recorded) { x.Rev = 4 }, "illegal": func(x *recorded) { x.Moves = []string{"2g2e"} }, "unknown": func(x *recorded) { x.ID = "../x" },
	} {
		x := game
		if bad(&x); true {
			if _, err := g.save(x); err == nil {
				t.Errorf("%s: saved", name)
			}
		}
	}
	x, err := g.save(game)
	if err != nil || x.Opponent != "Ken" || x.Rev != 1 {
		t.Fatalf("%+v %v", x, err)
	}
	wait := func() recordedView {
		for range 300 {
			if v, err := g.get(x.ID); err != nil || !v.Busy {
				return v
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("the analysis does not end")
		return recordedView{}
	}
	if _, err := g.analyse(x.ID); err != nil {
		t.Fatal(err)
	}
	v := wait()
	// 9g9f ignores the bishop that has just promoted by the rook; the moves before it are fine.
	if v.Analysis == nil || len(v.Analysis.Scores) != 6 || len(v.Analysis.Mistakes) != 1 || v.Analysis.Mistakes[0].Ply != 4 || v.Analysis.Scores[5] > -300 {
		t.Fatalf("%+v %s", v.Analysis, v.Problem)
	}
	m := v.Analysis.Mistakes[0]
	for move, ok := range map[string]bool{m.Best: true, m.Move: false, "1g1f": false} {
		if a, err := g.try(x.ID, 4, move); err != nil || a.OK != ok {
			t.Errorf("%s: %+v %v", move, a, err)
		}
	}
	if _, err := g.try(x.ID, 4, "1a1b"); !errors.Is(err, errIllegal) {
		t.Error("illegal answer:", err)
	}
	// Another name keeps the analysis, another move ends it, and an old version is refused.
	x.Opponent, x.By = "Aya", "other"
	y, err := g.save(x)
	if err != nil || y.Analysis == nil || y.Rev != 2 {
		t.Fatalf("%+v %v", y, err)
	}
	if _, err := g.save(game); !errors.Is(err, errRev) {
		t.Error("an old version from another page:", err)
	}
	// The page that saved last did not hear the answer and sends it again: still one game, and the newest state.
	if y, err = g.save(x); err != nil || y.Analysis == nil || y.Rev != 3 || len(g.list()) != 1 {
		t.Errorf("sent again: %+v %v", y, err)
	}
	again, err := openRecorder(dir, g.engine, g.check)
	if err != nil || len(again.list()) != 1 || again.list()[0].Opponent != "Aya" || again.list()[0].Analysis == nil {
		t.Fatalf("after a restart: %v", err)
	}
	y.Moves = y.Moves[:4]
	if y, err = g.save(y); err != nil || y.Analysis != nil {
		t.Fatalf("%+v %v", y, err)
	}
	if err := g.remove(y.ID); err != nil || len(g.list()) != 0 {
		t.Error("not deleted", err)
	}
	if left, _ := os.ReadDir(g.dir); len(left) != 0 {
		t.Error("files left:", left)
	}
}

// A missed mate is a mistake, however good the position stays; a slower mate is none. The games are the puzzles'.
func TestMissedMate(t *testing.T) {
	t.Parallel()
	g := testApp(t, t.TempDir(), "").recorder
	b, err := os.ReadFile("testdata/puzzle-games.json")
	if err != nil {
		t.Fatal(err)
	}
	var games map[int]string
	if err := json.Unmarshal(b, &games); err != nil {
		t.Fatal(err)
	}
	missed := 0
	for _, p := range read[[]puzzle](t, "puzzles.json")[:12] {
		moves := strings.Fields(games[p.ID])
		now, err := g.check.position("", moves)
		if err != nil {
			t.Fatal(err)
		}
		if c, err := g.check.compare(moves, p.Line[0], 300); err != nil || c.Loss != 0 || c.top < mateScore {
			t.Errorf("puzzle %d: the mate: %+v %v", p.ID, c, err)
		}
		c, err := g.check.compare(moves, now.Legal[0], 300)
		if err != nil {
			t.Fatal(err)
		}
		if c.own < mateScore {
			if missed++; c.Loss < 90000 {
				t.Errorf("puzzle %d: missed the mate: %+v", p.ID, c)
			}
		} else if c.Loss != 0 {
			t.Errorf("puzzle %d: a slower mate: %+v", p.ID, c)
		}
	}
	if missed == 0 {
		t.Error("no missed mate among them")
	}
}
