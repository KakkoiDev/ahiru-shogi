package main

import (
	"encoding/json"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func read[T any](t *testing.T, name string) T {
	t.Helper()
	var out T
	b, err := files.ReadFile("static/" + name)
	if err == nil {
		err = json.Unmarshal(b, &out)
	}
	if err != nil {
		t.Fatal(name, err)
	}
	return out
}

// spread runs f over the items on a few engines at once.
func spread[T any](t *testing.T, items []T, f func(*engine, T)) {
	var wg sync.WaitGroup
	work := make(chan T)
	for range 4 {
		e := testEngine(t)
		wg.Go(func() {
			for item := range work {
				f(e, item)
			}
		})
	}
	for _, item := range items {
		work <- item
	}
	close(work)
	wg.Wait()
}

func TestLinesAreLegal(t *testing.T) {
	t.Parallel()
	type line struct {
		ID    string
		Start []string
		Moves []step
	}
	spread(t, read[[]line](t, "lines.json"), func(e *engine, l line) {
		moves := slices.Clone(l.Start)
		for _, s := range l.Moves {
			moves = append(moves, s.Move)
			if s.Why == "" {
				t.Errorf("%s: %s has no reason", l.ID, s.Move)
			}
		}
		if _, err := e.position("", moves); err != nil {
			t.Errorf("%s: %v", l.ID, err)
		}
		if len(l.Moves)%2 == 0 && len(l.Start)%2 == 0 {
			t.Errorf("%s ends on the opponent's move", l.ID)
		}
	})
}

// Each trap teaches something true: the accepted moves are good, and the natural mistake is clearly worse.
func TestTrapsHoldUp(t *testing.T) {
	t.Parallel()
	type trap struct {
		ID, Side, Mistake  string
		Moves, Good, After []string
	}
	spread(t, read[[]trap](t, "traps.json"), func(e *engine, c trap) {
		if (len(c.Moves)%2 == 0) != (c.Side == "sente") {
			t.Errorf("%s: not %s's turn", c.ID, c.Side)
		}
		if _, err := e.position("", append(append(slices.Clone(c.Moves), c.Good[0]), c.After...)); err != nil {
			t.Errorf("%s: what follows: %v", c.ID, err)
		}
		bad, err := e.advise(c.Moves, c.Mistake, 1500)
		if err != nil || bad.Loss < 140 {
			t.Errorf("%s: the mistake %s costs only %d (%v)", c.ID, c.Mistake, bad.Loss, err)
		}
		for _, m := range c.Good {
			a, err := e.advise(c.Moves, m, 1500)
			if err != nil || a.Loss > bad.Loss-100 {
				t.Errorf("%s: %s loses %d, the mistake %d (%v)", c.ID, m, a.Loss, bad.Loss, err)
			}
			t.Logf("%s: %s loses %d; mistake %s loses %d", c.ID, m, a.Loss, c.Mistake, bad.Loss)
		}
	})
}

// Every puzzle is proven again, as given and mirrored: shortest length, every first move, and a line that ends in mate.
func TestPuzzlesAreProven(t *testing.T) {
	t.Parallel()
	list := read[[]puzzle](t, "puzzles.json")
	if len(list) < 400 {
		t.Errorf("only %d puzzles", len(list))
	}
	b, err := os.ReadFile("testdata/puzzle-games.json")
	if err != nil {
		t.Fatal(err)
	}
	var games map[int]string
	if err := json.Unmarshal(b, &games); err != nil {
		t.Fatal(err)
	}
	duck := read[map[string][]step](t, "steps.json")
	var ofBoth atomic.Int32
	defer func() {
		if n := ofBoth.Load(); n < 100 {
			t.Errorf("only %d puzzles where both played the Duck", n)
		}
	}()
	seen := map[string]bool{}
	for _, p := range list {
		if seen[p.SFEN] || seen[p.view(true).SFEN] {
			t.Errorf("puzzle %d is there twice", p.ID)
		}
		seen[p.SFEN] = true
	}
	spread(t, list, func(e *engine, p puzzle) {
		// The position comes from the bots' game, and one of them, or both, had played the whole Duck before it.
		moves, side := strings.Fields(games[p.ID]), strings.Fields(p.Source)[0]
		if at, err := e.position("", moves); err != nil || bare(at.SFEN) != bare(p.SFEN) {
			t.Errorf("puzzle %d is not from its game: %v", p.ID, err)
		}
		sides := []string{side}
		if side == "both" {
			sides = []string{"sente", "gote"}
			ofBoth.Add(1)
		}
		for _, side := range sides {
			for _, s := range duck[side] {
				if !played(moves, s.Move, map[string]int{"sente": 0, "gote": 1}[side]) {
					t.Errorf("puzzle %d: %s never played %s", p.ID, side, s.Move)
				}
			}
		}
		if p.ID%2 == 0 {
			p = p.view(true)
		}
		err := e.with(p.SFEN, nil, func(now position) error {
			v := e.prover(20 * time.Second)
			for n := 1; n <= p.Mate; n++ {
				won, err := v.attacks(now, n, true)
				if err != nil {
					return err
				}
				slices.Sort(won)
				first := slices.Sorted(slices.Values(p.First))
				if n < p.Mate && len(won) > 0 || n == p.Mate && !slices.Equal(won, first) {
					t.Errorf("puzzle %d in %d: %v, want %v in %d", p.ID, n, won, first, p.Mate)
				}
			}
			return nil
		})
		if err != nil {
			t.Errorf("puzzle %d: %v", p.ID, err)
		}
		end, err := e.position(p.SFEN, p.Line)
		if err != nil || !end.Check || len(end.Legal) != 0 || len(p.Line) != 2*p.Mate-1 {
			t.Errorf("puzzle %d: the line does not mate: %v", p.ID, err)
		}
	})
}

func TestJudgingAPuzzle(t *testing.T) {
	t.Parallel()
	e := testEngine(t)
	for _, p := range read[[]puzzle](t, "puzzles.json") {
		if p.Mate != 3 {
			continue
		}
		p = p.view(true)
		var moves []string
		for range p.Mate {
			line, err := e.solve(p, moves)
			if err != nil {
				t.Fatal(err)
			}
			v, err := e.judge(p, append(slices.Clone(moves), line[0]))
			if err != nil || !v.OK {
				t.Fatalf("puzzle %d: %s refused: %+v %v", p.ID, line[0], v, err)
			}
			if moves = v.Moves; v.Mate {
				break
			}
		}
		if len(moves)%2 != 1 {
			t.Fatalf("puzzle %d did not end: %v", p.ID, moves)
		}
		start, _ := e.position(p.SFEN, nil)
		for _, m := range start.Legal { // any other first move is refused
			if slices.Contains(p.First, m) {
				continue
			}
			if v, err := e.judge(p, []string{m}); err != nil || v.OK {
				t.Fatalf("puzzle %d: %s accepted (%v)", p.ID, m, err)
			}
		}
		return
	}
	t.Fatal("no mate in 3")
}
