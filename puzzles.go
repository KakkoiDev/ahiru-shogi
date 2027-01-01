package main

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

const proofTime = 8 * time.Second // for an answer given while someone waits

func loadPuzzles() (map[int]puzzle, error) {
	b, err := files.ReadFile("static/puzzles.json")
	if err != nil {
		return nil, err
	}
	var list []puzzle
	if err := json.Unmarshal(b, &list); err != nil {
		return nil, err
	}
	out := make(map[int]puzzle, len(list))
	for _, p := range list {
		out[p.ID] = p
	}
	return out, nil
}

// view is the puzzle as shown: as it was, or with left and right exchanged, so that it is solved and not remembered.
func (p puzzle) view(mirror bool) puzzle {
	if !mirror {
		return p
	}
	rows, rest, _ := strings.Cut(p.SFEN, " ")
	list := strings.Split(rows, "/")
	for i, row := range list {
		var squares []string
		for j := 0; j < len(row); j++ {
			if row[j] == '+' {
				squares = append(squares, row[j:j+2])
				j++
			} else {
				squares = append(squares, row[j:j+1])
			}
		}
		slices.Reverse(squares)
		list[i] = strings.Join(squares, "")
	}
	p.SFEN = strings.Join(list, "/") + " " + rest
	p.First, p.Line = mirrorMoves(p.First), mirrorMoves(p.Line)
	return p
}

func mirrorMoves(moves []string) []string {
	out := make([]string, len(moves))
	for i, m := range moves {
		b := []byte(m)
		if b[1] != '*' {
			b[0] = '0' + 10 - (b[0] - '0')
		}
		b[2] = '0' + 10 - (b[2] - '0')
		out[i] = string(b)
	}
	return out
}

type verdict struct {
	OK       bool     `json:"ok"`
	Check    bool     `json:"check"` // the solver's move gave check
	Mate     bool     `json:"mate"`
	Moves    []string `json:"moves"` // with the defence's reply
	Position position `json:"position"`
}

// judge looks at the moves so far, the solver's last. Any move that still mates in time is right, not only the
// recorded one: the proof decides.
func (e *engine) judge(p puzzle, moves []string) (verdict, error) {
	out := verdict{OK: true, Moves: moves}
	err := e.with(p.SFEN, moves, func(now position) error {
		out.Position = now
		if len(moves) == 0 {
			return nil
		}
		left := p.Mate - (len(moves)+1)/2
		if len(moves)%2 == 0 || left < 0 {
			return errors.New("not the solver's move")
		}
		out.Check = now.Check
		v := e.prover(proofTime)
		ok := false
		var err error
		if now.Check {
			if ok, err = v.falls(now, left); err != nil {
				return err
			}
		}
		if !ok {
			out.OK = false
			return nil
		}
		if len(now.Legal) == 0 {
			out.Mate = true
			return nil
		}
		move, next, err := v.reply(now, left)
		if err != nil {
			return err
		}
		out.Moves = append(slices.Clone(moves), move)
		out.Position = next
		return nil
	})
	return out, err
}

// solve gives the rest of a line to mate, for the solver to move.
func (e *engine) solve(p puzzle, moves []string) ([]string, error) {
	if len(moves) < len(p.Line) && slices.Equal(moves, p.Line[:len(moves)]) {
		return p.Line[len(moves):], nil
	}
	var out []string
	err := e.with(p.SFEN, moves, func(now position) error {
		left := p.Mate - len(moves)/2
		if len(moves)%2 == 1 || left < 1 {
			return errors.New("not the solver's turn")
		}
		v := e.prover(proofTime)
		won, err := v.attacks(now, left, true)
		if err != nil {
			return err
		}
		if len(won) == 0 {
			return errors.New("no mate from here")
		}
		out, err = v.line(now, won[0], left)
		return err
	})
	return out, err
}
