package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// engine talks USI to one Fairy-Stockfish process. It is also the rulebook: legal moves, check and mate come
// from it, so the app has no second copy of the shogi rules. One request at a time; a stuck or dead process is
// killed and started again on the next request.
type engine struct {
	path  string
	mu    sync.Mutex
	cmd   *exec.Cmd
	in    io.WriteCloser
	lines chan string
}

type position struct {
	SFEN  string   `json:"sfen"`
	Legal []string `json:"legal"`
	Check bool     `json:"check"`
}

var errIllegal = errors.New("that move is not legal here")
var moveShape = regexp.MustCompile(`^([1-9][a-i][1-9][a-i]\+?|[PLNSGBR]\*[1-9][a-i])$`)
var perftLine = regexp.MustCompile(`^(\S+): \d+$`)

const maxMoves = 600

func (e *engine) start() error {
	cmd := exec.Command(e.path)
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	lines := make(chan string, 1024)
	go func() {
		s := bufio.NewScanner(out)
		for s.Scan() {
			lines <- s.Text()
		}
		close(lines)
		_ = cmd.Wait()
	}()
	e.cmd, e.in, e.lines = cmd, in, lines
	if _, err := e.ask("usi", "usiok"); err != nil {
		return err
	}
	_, err = e.ask("setoption name UCI_Variant value shogi\nsetoption name Hash value 64\nisready", "readyok")
	return err
}

func (e *engine) stop() {
	if e.cmd == nil {
		return
	}
	_ = e.cmd.Process.Kill()
	go func(l chan string) { // let the reader finish
		for range l {
		}
	}(e.lines)
	e.cmd = nil
}

func (e *engine) close() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.stop()
}

// ask sends commands and collects lines up to the one that starts with until.
func (e *engine) ask(commands, until string) ([]string, error) {
	return e.askN(commands, until, 1)
}

// askN collects lines up to the n-th one that starts with until: one answer each for a batch of commands.
func (e *engine) askN(commands, until string, n int) ([]string, error) {
	go func(in io.Writer) { _, _ = io.WriteString(in, commands+"\n") }(e.in) // a dead engine shows as closed lines
	var got []string
	deadline := time.After(15 * time.Second)
	for {
		select {
		case line, ok := <-e.lines:
			if !ok {
				e.stop()
				return nil, errors.New("the engine stopped")
			}
			got = append(got, line)
			if strings.HasPrefix(line, until) {
				if n--; n == 0 {
					return got, nil
				}
			}
		case <-deadline:
			e.stop()
			return nil, errors.New("the engine did not answer")
		}
	}
}

// setup makes the USI position command: from the normal start, or from a puzzle's SFEN (ours, always move number 1).
func setup(start string, moves []string) (string, error) {
	if len(moves) > maxMoves {
		return "", errors.New("this game is too long")
	}
	for _, m := range moves {
		if !moveShape.MatchString(m) {
			return "", errIllegal
		}
	}
	cmd := "position startpos"
	if start != "" {
		cmd = "position sfen " + start
	}
	if len(moves) > 0 {
		cmd += " moves " + strings.Join(moves, " ")
	}
	return cmd, nil
}

// with runs f with a live engine set to the position after moves, which are all checked to be legal.
func (e *engine) with(start string, moves []string, f func(position) error) error {
	set, err := setup(start, moves)
	if err != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.cmd == nil {
		if err := e.start(); err != nil {
			return err
		}
	}
	lines, err := e.ask(set+"\nd\ngo perft 1", "Nodes searched")
	if err != nil {
		return err
	}
	p := readPosition(lines)
	// The engine silently stops at the first illegal move; the SFEN's move number shows where it got to.
	if !strings.HasSuffix(p.SFEN, fmt.Sprintf(" %d", len(moves)+1)) {
		return errIllegal
	}
	return f(p)
}

func readPosition(lines []string) position {
	p := position{Legal: []string{}}
	for _, l := range lines {
		if s, ok := strings.CutPrefix(l, "Sfen: "); ok {
			p.SFEN = s
		} else if s, ok := strings.CutPrefix(l, "Checkers:"); ok {
			p.Check = strings.TrimSpace(s) != ""
		} else if m := perftLine.FindStringSubmatch(l); m != nil && moveShape.MatchString(m[1]) {
			p.Legal = append(p.Legal, m[1])
		}
	}
	return p
}

func (e *engine) position(start string, moves []string) (position, error) {
	var out position
	err := e.with(start, moves, func(p position) error { out = p; return nil })
	return out, err
}

type found struct {
	move, reply string
	score       int // centipawns for the side to move; near 100000 is mate
}

// search returns the move chosen, the expected reply and the score. only limits it to one move.
func (e *engine) search(skill, ms int, only string) (found, error) {
	cmd := fmt.Sprintf("setoption name Skill_Level value %d\ngo movetime %d", skill, ms)
	if only != "" {
		cmd += " searchmoves " + only
	}
	lines, err := e.ask(cmd, "bestmove")
	if err != nil {
		return found{}, err
	}
	var out found
	for _, l := range lines {
		f := strings.Fields(l)
		if i := slices.Index(f, "pv"); i > 0 && i+2 < len(f) {
			out.reply = f[i+2]
		} else if i > 0 {
			out.reply = ""
		}
		for i := 0; i+2 < len(f); i++ {
			if f[i] != "score" {
				continue
			}
			n, _ := strconv.Atoi(f[i+2])
			if f[i+1] == "mate" {
				if strings.HasPrefix(f[i+2], "-") || n == 0 {
					n = -100000 - n
				} else {
					n = 100000 - n
				}
			}
			out.score = n
		}
	}
	out.move = strings.Fields(lines[len(lines)-1])[1]
	return out, nil
}

// reply picks the engine's move.
func (e *engine) reply(moves []string, skill, ms int) (string, error) {
	var best string
	err := e.with("", moves, func(p position) error {
		if len(p.Legal) == 0 {
			return errors.New("the game is over")
		}
		f, err := e.search(skill, ms, "")
		best = f.move
		return err
	})
	return best, err
}

type advice struct {
	Best  string `json:"best"`  // the engine's own choice
	Loss  int    `json:"loss"`  // how much worse the asked move is, in centipawns
	Reply string `json:"reply"` // the engine's answer to the asked move
}

// advise compares move with the engine's own choice in the position after moves.  Each gets ms of thinking.
func (e *engine) advise(moves []string, move string, ms int) (advice, error) {
	var a advice
	err := e.with("", moves, func(p position) error {
		if !slices.Contains(p.Legal, move) {
			return errIllegal
		}
		top, err := e.search(20, ms, "")
		if err != nil {
			return err
		}
		own, err := e.search(20, ms, move)
		if err != nil {
			return err
		}
		a = advice{Best: top.move, Loss: max(0, top.score-own.score), Reply: own.reply}
		if top.move == move {
			a.Loss = 0
		}
		return nil
	})
	return a, err
}
