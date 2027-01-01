package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand/v2"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

type step struct{ Move, Why string }

type puzzle struct {
	ID     int      `json:"id"`
	Mate   int      `json:"mate"`   // the solver's moves
	SFEN   string   `json:"sfen"`   // move number 1
	First  []string `json:"first"`  // every first move that mates in time
	Line   []string `json:"line"`   // one of them, against the longest defence
	Source string   `json:"source"` // which side had the Duck, and after how many moves the position arose
	game   []string // the bots' moves up to the position, kept in testdata so that the tests can check where it is from
}

const firstPuzzle = 1001 // 1 to 548 were an older set, and saved progress knows puzzles by number

// mine plays fast engine games that begin with the Duck and keeps positions with a proven mate, as Schness does
// with its own games. One side always plays the Duck, or with both each
// side does, and only positions after its tenth move count. New puzzles are added to the file; numbers never change. Seeds make the games varied; the proofs make the puzzles right.
func mine(path, out string, games int, limit time.Duration, both bool) error {
	var steps map[string][]step
	b, err := files.ReadFile("static/steps.json")
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, &steps); err != nil {
		return err
	}
	var old []puzzle
	from := map[int]string{}
	for name, into := range map[string]any{out: &old, "testdata/puzzle-games.json": &from} {
		b, err := os.ReadFile(name)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err == nil {
			err = json.Unmarshal(b, into)
		}
		if err != nil {
			return err
		}
	}
	known, top := map[string]bool{}, firstPuzzle-1
	for _, p := range old {
		known[bare(p.SFEN)], known[bare(p.view(true).SFEN)] = true, true
		top = max(top, p.ID)
	}
	end := time.Now().Add(limit)
	var mu sync.Mutex
	var wg sync.WaitGroup
	found := map[string]puzzle{}
	played, next := 0, 0
	for range 8 {
		wg.Go(func() {
			e := &engine{path: path}
			defer e.close()
			for {
				mu.Lock()
				id := next
				next++
				mu.Unlock()
				if id >= games || time.Now().After(end) {
					return
				}
				p, err := mineGame(e, steps, id, both)
				mu.Lock()
				if err != nil {
					log.Printf("game %d: %v", id, err)
				}
				played++
				if p != nil && !known[bare(p.SFEN)] {
					known[bare(p.SFEN)], known[bare(p.view(true).SFEN)] = true, true
					found[bare(p.SFEN)] = *p
				}
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	list := make([]puzzle, 0, len(found))
	for _, p := range found {
		list = append(list, p)
	}
	slices.SortFunc(list, func(a, b puzzle) int {
		if a.Mate != b.Mate {
			return a.Mate - b.Mate
		}
		return strings.Compare(a.SFEN, b.SFEN)
	})
	count := map[int]int{}
	for i := range list {
		list[i].ID = top + 1 + i
		from[list[i].ID] = strings.Join(list[i].game, " ")
		count[list[i].Mate]++
	}
	log.Printf("%d games, puzzles by length: %v", played, count)
	list = append(old, list...)
	// One puzzle per line, so a diff can be read.
	var text strings.Builder
	text.WriteString("[\n")
	for i, p := range list {
		line, err := json.Marshal(p)
		if err != nil {
			return err
		}
		text.Write(line)
		if i < len(list)-1 {
			text.WriteByte(',')
		}
		text.WriteByte('\n')
	}
	text.WriteString("]\n")
	kept, err := json.MarshalIndent(from, "", " ")
	if err != nil {
		return err
	}
	return errors.Join(os.WriteFile(out, []byte(text.String()), 0o644), os.WriteFile("testdata/puzzle-games.json", append(kept, '\n'), 0o644))
}

func mineGame(e *engine, steps map[string][]step, id int, both bool) (*puzzle, error) {
	rng := rand.New(rand.NewPCG(20270101, uint64(id)))
	side, parity := "sente", 0
	if id%2 == 1 {
		side, parity = "gote", 1
	}
	var todo [2][]step
	todo[parity] = slices.Clone(steps[side])
	if both {
		todo[1-parity], side = slices.Clone(steps[other(side)]), "both sides"
		rng = rand.New(rand.NewPCG(20270102, uint64(id)))
	}
	skills := [2]int{rng.IntN(16) - 6, rng.IntN(16) - 6}
	var moves []string
	var seen []position
	set := 0 // moves played when every Duck was complete
	for len(moves) < 180 {
		p, err := e.position("", moves)
		if err != nil {
			return nil, err
		}
		seen = append(seen, p)
		if len(p.Legal) == 0 {
			break
		}
		if who := len(moves) % 2; len(todo[who]) > 0 {
			if i := slices.IndexFunc(todo[who], func(s step) bool { return slices.Contains(p.Legal, s.Move) }); i >= 0 && !p.Check {
				moves = append(moves, todo[who][i].Move)
				if todo[who] = slices.Delete(todo[who], i, i+1); len(todo[0])+len(todo[1]) == 0 {
					set = len(moves)
				}
				continue
			}
		}
		m, err := e.reply(moves, skills[len(moves)%2], 15)
		if err != nil {
			return nil, err
		}
		if m == "resign" {
			break
		}
		moves = append(moves, m)
	}
	if set == 0 {
		return nil, nil // the other side never let a Duck be finished
	}
	want := id%3 + 1 // the lengths in turn, so that the set is not all mates in one
	var best *puzzle
	e.mu.Lock()
	defer e.mu.Unlock()
	for i := len(seen) - 1; i >= set && i > len(seen)-14; i-- {
		p := seen[i]
		p.SFEN = bare(p.SFEN) + " 1"
		if len(p.Legal) == 0 {
			continue
		}
		if e.cmd == nil {
			if err := e.start(); err != nil {
				return nil, err
			}
		}
		// A quick look first: the slow proof is only for positions where the engine already sees a mate.
		if _, err := e.ask("position sfen "+p.SFEN+"\nisready", "readyok"); err != nil {
			return nil, err
		}
		if f, err := e.search(20, 25, ""); err != nil {
			return nil, err
		} else if f.score < 99000 {
			continue
		}
		v := e.prover(3 * time.Second)
		for n := 1; n <= want; n++ {
			won, err := v.attacks(p, n, true)
			if err != nil {
				break // too slow: not a puzzle that could be checked quickly either
			}
			if len(won) == 0 {
				continue
			}
			if len(won) > 2 || best != nil && best.Mate >= n {
				break
			}
			line, err := v.line(p, won[0], n)
			if err != nil {
				break
			}
			if len(line) != 2*n-1 {
				return nil, fmt.Errorf("line of %d moves for a mate in %d", len(line), n)
			}
			best = &puzzle{Mate: n, SFEN: p.SFEN, First: won, Line: line, Source: fmt.Sprintf("%s Duck, after %d moves", side, i), game: slices.Clone(moves[:i])}
			break
		}
		if best != nil && best.Mate == want {
			break
		}
	}
	return best, nil
}
