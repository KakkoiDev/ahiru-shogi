package main

import (
	"errors"
	"slices"
	"strings"
	"time"
)

// A mate puzzle follows the tsume rule: every move of the solver gives check. "Mate in n" counts the solver's moves
// and holds against every legal defence, which the prover checks move by move with the engine's own move lists.
type prover struct {
	e     *engine
	until time.Time
	memo  map[string]bounds // by SFEN without its move number
}

// bounds: the fewest moves proved enough, and the most proved too few.
type bounds struct{ enough, short int }

var errSlow = errors.New("the proof took too long")

func (e *engine) prover(limit time.Duration) *prover {
	return &prover{e: e, until: time.Now().Add(limit), memo: map[string]bounds{}}
}

func bare(sfen string) string { return sfen[:strings.LastIndexByte(sfen, ' ')] }

// children plays each move from p and returns the positions, in order. With checksOnly, only checks get their legal moves.
func (v *prover) children(p position, moves []string, checksOnly bool) ([]position, error) {
	if time.Now().After(v.until) {
		return nil, errSlow
	}
	out := make([]position, len(moves))
	// Two batches, because the engine lists moves on another thread: a "d" sent behind it could answer first.
	batch := func(idx []int, command, until string, take func(i int, lines []string)) error {
		if len(idx) == 0 {
			return nil
		}
		commands := make([]string, len(idx))
		for k, i := range idx {
			commands[k] = "position sfen " + bare(p.SFEN) + " 1 moves " + moves[i] + "\n" + command
		}
		lines, err := v.e.askN(strings.Join(commands, "\n"), until, len(idx))
		if err != nil {
			return err
		}
		from, n := 0, 0
		for k, l := range lines {
			if strings.HasPrefix(l, until) {
				take(idx[n], lines[from:k+1])
				from, n = k+1, n+1
			}
		}
		return nil
	}
	idx := make([]int, len(moves))
	for i := range idx {
		idx[i] = i
	}
	if err := batch(idx, "d", "Checkers:", func(i int, lines []string) { out[i] = readPosition(lines) }); err != nil {
		return nil, err
	}
	if checksOnly {
		idx = slices.DeleteFunc(idx, func(i int) bool { return !out[i].Check })
	}
	return out, batch(idx, "go perft 1", "Nodes searched", func(i int, lines []string) { out[i].Legal = readPosition(lines).Legal })
}

// attacks: can the side to move mate within n of its moves, always checking? It returns every first move that does.
func (v *prover) attacks(p position, n int, all bool) ([]string, error) {
	key := bare(p.SFEN)
	b, known := v.memo[key]
	if !known {
		b = bounds{enough: 1 << 20}
	}
	if n <= b.short {
		return nil, nil
	}
	if !all && n >= b.enough {
		return []string{""}, nil // known to work; the caller only asks whether
	}
	kids, err := v.children(p, p.Legal, true)
	if err != nil {
		return nil, err
	}
	var won []string
	for i, c := range kids {
		if !c.Check {
			continue
		}
		ok, err := v.falls(c, n-1)
		if err != nil {
			return nil, err
		}
		if ok {
			won = append(won, p.Legal[i])
			if !all {
				break
			}
		}
	}
	if len(won) > 0 {
		b.enough = min(b.enough, n)
	} else {
		b.short = max(b.short, n)
	}
	v.memo[key] = b
	return won, nil
}

// falls: is the side to move, in check, mated whatever it plays, with n attacking moves left?
func (v *prover) falls(p position, n int) (bool, error) {
	if len(p.Legal) == 0 {
		return p.Check, nil
	}
	if n <= 0 {
		return false, nil
	}
	kids, err := v.children(p, p.Legal, false)
	if err != nil {
		return false, err
	}
	for _, c := range kids {
		won, err := v.attacks(c, n, false)
		if err != nil || len(won) == 0 {
			return false, err
		}
	}
	return true, nil
}

// reply picks the defence that lasts longest, for a position that falls within n.
func (v *prover) reply(p position, n int) (string, position, error) {
	kids, err := v.children(p, p.Legal, false)
	if err != nil {
		return "", position{}, err
	}
	for i, c := range kids {
		won, err := v.attacks(c, n-1, false)
		if err != nil {
			return "", position{}, err
		}
		if len(won) == 0 {
			return p.Legal[i], c, nil
		}
	}
	return p.Legal[0], kids[0], nil
}

// line plays first and then the longest defence, to mate within n of the solver's moves.
func (v *prover) line(p position, first string, n int) ([]string, error) {
	var out []string
	for {
		kids, err := v.children(p, []string{first}, false)
		if err != nil {
			return nil, err
		}
		out, p, n = append(out, first), kids[0], n-1
		if len(p.Legal) == 0 {
			return out, nil
		}
		move, next, err := v.reply(p, n)
		if err != nil {
			return nil, err
		}
		won, err := v.attacks(next, n, true)
		if err != nil {
			return nil, err
		}
		if len(won) == 0 {
			return nil, errors.New("the line does not mate")
		}
		out, p, first = append(out, move), next, won[0]
	}
}
