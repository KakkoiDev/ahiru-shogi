package main

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// Games the owner played elsewhere, such as over a real board, put in move by move. Each is one file with its analysis.
type recorded struct {
	ID       string    `json:"id"`
	Rev      int       `json:"rev"` // goes up with every save, so that two devices do not overwrite each other
	By       string    `json:"by"`  // the page that saved it last: that page may save again even if it did not hear our answer
	Opponent string    `json:"opponent"`
	Side     string    `json:"side"`   // the owner's
	Result   string    `json:"result"` // won, lost, draw, or empty
	Date     string    `json:"date"`   // the day it was played
	Created  time.Time `json:"created"`
	Moves    []string  `json:"moves"`
	Analysis *analysis `json:"analysis,omitempty"`
}

type analysis struct {
	At       time.Time `json:"at"`
	Scores   []int     `json:"scores"` // for the owner, after 0, 1, 2... moves; near 100000 is mate
	Mistakes []mistake `json:"mistakes"`
}

// mistake is one of the owner's moves that the engine, asked twice, finds much worse than its own choice.
type mistake struct {
	Ply   int    `json:"ply"` // moves before it
	Move  string `json:"move"`
	Best  string `json:"best"`
	Loss  int    `json:"loss"`
	Reply string `json:"reply"` // the answer that shows why
	Mate  bool   `json:"mate"`  // it missed a forced mate
}

const (
	mateScore   = 99000
	mistakeLoss = 300 // centipawns
	duckLoss    = 400 // for a move of the Duck's order: ordinary ones cost up to 284
	goodLoss    = 120 // an answer this close to the best one is right
	quickLook   = 250 // ms for each position
	slowLook    = 1200
	maxRecorded = 5000
)

var (
	errRev     = errors.New("this game was changed on another device")
	errRequest = errors.New("the game is not complete")
	idShape    = regexp.MustCompile(`^[a-z0-9]{12,40}$`)
	dayShape   = regexp.MustCompile(`^\d{4}-\d\d-\d\d$`)
)

type recorder struct {
	mu      sync.Mutex
	dir     string
	engine  *engine // its own, so that an analysis does not hold up the board
	check   *engine // the board's: rules and answers
	byID    map[string]*recorded
	running string // the game being analysed
	done    int
	total   int
	queue   []string
	problem map[string]string
	closed  bool
	duck    map[string][]step
}

func openRecorder(dir string, e, check *engine) (*recorder, error) {
	g := &recorder{dir: filepath.Join(dir, "recorded"), engine: e, check: check, byID: map[string]*recorded{}, problem: map[string]string{}}
	if err := os.MkdirAll(g.dir, 0o700); err != nil {
		return nil, err
	}
	b, err := files.ReadFile("static/steps.json")
	if err == nil {
		err = json.Unmarshal(b, &g.duck)
	}
	if err != nil {
		return nil, err
	}
	names, err := filepath.Glob(filepath.Join(g.dir, "*.json"))
	if err != nil {
		return nil, err
	}
	for _, name := range names {
		b, err := os.ReadFile(name)
		var x recorded
		if err == nil {
			err = json.Unmarshal(b, &x)
		}
		if err != nil || x.ID+".json" != filepath.Base(name) {
			log.Printf("skipped the recorded game %s: %v", name, err)
			continue
		}
		g.byID[x.ID] = &x
	}
	return g, nil
}

func (g *recorder) write(x *recorded) error { return writeFile(filepath.Join(g.dir, x.ID+".json"), x) }

// save keeps a new game (rev 0, with the page's own id, so that sending it twice makes one game) or its next version. New moves or another side end the old analysis.
func (g *recorder) save(x recorded) (recorded, error) {
	x.Opponent = strings.TrimSpace(x.Opponent)
	if !idShape.MatchString(x.ID) || x.Side != "sente" && x.Side != "gote" || !slices.Contains([]string{"", "won", "lost", "draw"}, x.Result) ||
		len([]rune(x.Opponent)) > 80 || !dayShape.MatchString(x.Date) || len(x.Moves) == 0 {
		return recorded{}, errRequest
	}
	if _, err := g.check.position("", x.Moves); err != nil {
		return recorded{}, err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	old := g.byID[x.ID]
	if old == nil {
		if x.Rev != 0 {
			return recorded{}, errNoGame
		}
		if len(g.byID) >= maxRecorded {
			return recorded{}, errTooMany
		}
		x.Rev, x.Created, x.Analysis = 1, time.Now().UTC(), nil
	} else {
		if old.Rev != x.Rev && (x.By == "" || x.By != old.By) {
			return recorded{}, errRev
		}
		x.Rev, x.Created, x.Analysis = old.Rev+1, old.Created, old.Analysis
		if x.Side != old.Side || !slices.Equal(x.Moves, old.Moves) {
			x.Analysis = nil
			g.forget(x.ID)
		}
	}
	if err := g.write(&x); err != nil {
		return recorded{}, err
	}
	g.byID[x.ID] = &x
	return x, nil
}

func (g *recorder) forget(id string) {
	g.queue = slices.DeleteFunc(g.queue, func(q string) bool { return q == id })
	delete(g.problem, id)
}

func (g *recorder) remove(id string) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.byID[id] == nil {
		return errNoGame
	}
	if err := os.Remove(filepath.Join(g.dir, id+".json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	delete(g.byID, id)
	g.forget(id)
	return nil
}

type recordedView struct {
	recorded
	Busy    bool   `json:"busy"`
	Done    int    `json:"done"`
	Total   int    `json:"total"`
	Problem string `json:"problem"`
}

func (g *recorder) view(x *recorded) recordedView {
	v := recordedView{recorded: *x, Problem: g.problem[x.ID], Total: len(x.Moves) + 1}
	if v.Busy = g.running == x.ID || slices.Contains(g.queue, x.ID); g.running == x.ID {
		v.Done, v.Total = g.done, g.total
	}
	return v
}

func (g *recorder) list() []recordedView {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := []recordedView{}
	for _, x := range g.byID {
		out = append(out, g.view(x))
	}
	slices.SortFunc(out, func(a, b recordedView) int {
		if a.Date != b.Date {
			return strings.Compare(b.Date, a.Date)
		}
		return b.Created.Compare(a.Created)
	})
	return out
}

func (g *recorder) get(id string) (recordedView, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	x := g.byID[id]
	if x == nil {
		return recordedView{}, errNoGame
	}
	return g.view(x), nil
}

// analyse puts the game in the queue; one game at a time.
func (g *recorder) analyse(id string) (recordedView, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	x := g.byID[id]
	if x == nil {
		return recordedView{}, errNoGame
	}
	if g.running != id && !slices.Contains(g.queue, id) {
		delete(g.problem, id)
		g.queue = append(g.queue, id)
		if g.running == "" {
			g.running = g.queue[0]
			go g.work()
		}
	}
	return g.view(x), nil
}

func (g *recorder) work() {
	for {
		g.mu.Lock()
		if len(g.queue) == 0 || g.closed {
			g.running = ""
			g.mu.Unlock()
			return
		}
		id := g.queue[0]
		g.queue = g.queue[1:]
		x := g.byID[id]
		if x == nil {
			g.mu.Unlock()
			continue
		}
		side, moves := x.Side, slices.Clone(x.Moves)
		g.running, g.done, g.total = id, 0, len(moves)+1
		g.mu.Unlock()
		stale := func() bool {
			g.mu.Lock()
			defer g.mu.Unlock()
			now := g.byID[id]
			return g.closed || now == nil || now.Side != side || !slices.Equal(now.Moves, moves)
		}
		a, err := g.study(side, moves, stale)
		g.mu.Lock()
		// The game may have changed meanwhile: then this analysis is about another one.
		if now := g.byID[id]; now != nil && now.Side == side && slices.Equal(now.Moves, moves) && !g.closed {
			if err == nil {
				next := *now
				next.Analysis = a
				if err = g.write(&next); err == nil {
					g.byID[id] = &next
				}
			}
			if err != nil {
				log.Printf("analysis of %s: %v", id, err)
				g.problem[id] = err.Error()
			}
		}
		g.mu.Unlock()
	}
}

var errStale = errors.New("the game changed")

// worth flattens scores that only say "won" or "lost", so that a slip in a decided game is no mistake. Mate stays apart.
func worth(score int) int {
	if score >= mateScore || score <= -mateScore {
		return score
	}
	return max(-2000, min(2000, score))
}

// study scores every position, then asks again about the owner's moves that look bad.
func (g *recorder) study(side string, moves []string, stale func() bool) (*analysis, error) {
	sign := func(n int) int { // who moves after n moves, seen from the owner
		if (n%2 == 0) == (side == "sente") {
			return 1
		}
		return -1
	}
	a := &analysis{Scores: make([]int, len(moves)+1), Mistakes: []mistake{}}
	for n := range a.Scores {
		if stale() {
			return nil, errStale
		}
		err := g.engine.with("", moves[:n], func(p position) error {
			if len(p.Legal) == 0 {
				a.Scores[n] = -100000 * sign(n)
				return nil
			}
			f, err := g.engine.search(20, quickLook, "")
			a.Scores[n] = f.score * sign(n)
			return err
		})
		if err != nil {
			return nil, err
		}
		g.mu.Lock()
		g.done = n + 1
		g.mu.Unlock()
	}
	for n, move := range moves {
		if sign(n) < 0 || worth(a.Scores[n])-worth(a.Scores[n+1]) < mistakeLoss/2 {
			continue
		}
		if stale() {
			return nil, errStale
		}
		c, err := g.engine.compare(moves[:n], move, slowLook)
		if err != nil {
			return nil, err
		}
		limit := mistakeLoss
		if slices.ContainsFunc(g.duck[side], func(s step) bool { return s.Move == move }) && !played(moves[:n], move, n%2) {
			limit = duckLoss
		}
		missed := c.top >= mateScore && c.own < mateScore
		if c.Best != move && (missed || c.Loss >= limit) {
			a.Mistakes = append(a.Mistakes, mistake{Ply: n, Move: move, Best: c.Best, Loss: c.Loss, Reply: c.Reply, Mate: missed})
		}
	}
	a.At = time.Now().UTC()
	return a, nil
}

func played(moves []string, move string, parity int) bool {
	for i, m := range moves {
		if i%2 == parity && m == move {
			return true
		}
	}
	return false
}

type compared struct {
	advice
	top, own int
}

// compare is advise for judging a game: a slip in a decided position costs nothing, and a missed mate a lot.
func (e *engine) compare(moves []string, move string, ms int) (compared, error) {
	var c compared
	err := e.with("", moves, func(p position) error {
		if !slices.Contains(p.Legal, move) {
			return errIllegal
		}
		top, err := e.search(20, ms, "")
		if err != nil {
			return err
		}
		c = compared{advice{Best: top.move}, top.score, top.score}
		if top.move == move {
			c.Reply = top.reply
			return nil
		}
		own, err := e.search(20, ms, move)
		if err != nil {
			return err
		}
		c.own, c.Reply = own.score, own.reply
		if c.top >= mateScore && c.own >= mateScore {
			return nil // a slower mate is a mate
		}
		c.Loss = max(0, worth(c.top)-worth(c.own))
		return nil
	})
	return c, err
}

type answer struct {
	OK bool `json:"ok"`
	advice
}

// try judges an answer to the puzzle made from one of the owner's mistakes.
func (g *recorder) try(id string, ply int, move string) (answer, error) {
	g.mu.Lock()
	x := g.byID[id]
	g.mu.Unlock()
	if x == nil || x.Analysis == nil {
		return answer{}, errNoGame
	}
	i := slices.IndexFunc(x.Analysis.Mistakes, func(m mistake) bool { return m.Ply == ply })
	if i < 0 {
		return answer{}, errNoGame
	}
	m := x.Analysis.Mistakes[i]
	c, err := g.check.compare(x.Moves[:ply], move, slowLook/2)
	if err != nil {
		return answer{}, err
	}
	out := answer{OK: move == m.Best || c.Loss <= goodLoss, advice: c.advice}
	if move == m.Move || m.Mate && move != m.Best && c.own < mateScore {
		out.OK = false
	}
	return out, nil
}

func (g *recorder) close() {
	g.mu.Lock()
	g.closed = true
	g.mu.Unlock()
	g.engine.close()
}
