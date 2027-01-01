package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"regexp"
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
	if _, err := io.WriteString(e.in, commands+"\n"); err != nil {
		e.stop()
		return nil, err
	}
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
				return got, nil
			}
		case <-deadline:
			e.stop()
			return nil, errors.New("the engine did not answer")
		}
	}
}

func setup(moves []string) (string, error) {
	if len(moves) > maxMoves {
		return "", errors.New("this game is too long")
	}
	for _, m := range moves {
		if !moveShape.MatchString(m) {
			return "", errIllegal
		}
	}
	if len(moves) == 0 {
		return "position startpos", nil
	}
	return "position startpos moves " + strings.Join(moves, " "), nil
}

// with runs f with a live engine set to the position after moves, which are all checked to be legal.
func (e *engine) with(moves []string, f func(position) error) error {
	set, err := setup(moves)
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
	// The engine silently stops at the first illegal move; the SFEN's move number shows where it got to.
	if !strings.HasSuffix(p.SFEN, fmt.Sprintf(" %d", len(moves)+1)) {
		return errIllegal
	}
	return f(p)
}

func (e *engine) position(moves []string) (position, error) {
	var out position
	err := e.with(moves, func(p position) error { out = p; return nil })
	return out, err
}

// search returns the move chosen and its score in centipawns for the side to move. only limits it to one move.
func (e *engine) search(skill, ms int, only string) (string, int, error) {
	cmd := fmt.Sprintf("setoption name Skill_Level value %d\ngo movetime %d", skill, ms)
	if only != "" {
		cmd += " searchmoves " + only
	}
	lines, err := e.ask(cmd, "bestmove")
	if err != nil {
		return "", 0, err
	}
	score := 0
	for _, l := range lines {
		f := strings.Fields(l)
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
			score = n
		}
	}
	return strings.Fields(lines[len(lines)-1])[1], score, nil
}

// reply picks the engine's move.
func (e *engine) reply(moves []string, skill, ms int) (string, error) {
	var best string
	err := e.with(moves, func(p position) error {
		if len(p.Legal) == 0 {
			return errors.New("the game is over")
		}
		var err error
		best, _, err = e.search(skill, ms, "")
		return err
	})
	return best, err
}

type advice struct {
	Best string `json:"best"` // the engine's own choice
	Loss int    `json:"loss"` // how much worse the asked move is, in centipawns
}

// advise compares move with the engine's own choice in the position after moves.
func (e *engine) advise(moves []string, move string) (advice, error) {
	var a advice
	err := e.with(moves, func(p position) error {
		legal := false
		for _, m := range p.Legal {
			legal = legal || m == move
		}
		if !legal {
			return errIllegal
		}
		best, top, err := e.search(20, 400, "")
		if err != nil {
			return err
		}
		_, own, err := e.search(20, 400, move)
		if err != nil {
			return err
		}
		a = advice{Best: best, Loss: max(0, top-own)}
		if best == move {
			a.Loss = 0
		}
		return nil
	})
	return a, err
}
