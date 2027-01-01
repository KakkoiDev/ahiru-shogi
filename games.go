package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// A game between the owner and a person with the invite link. The link's token is the guest's seat and opens nothing
// else. Each game is one file, written after every move.
type game struct {
	ID      string      `json:"id"`
	Token   string      `json:"token,omitempty"`
	Owner   string      `json:"owner"` // the owner's side: sente or gote
	Guest   string      `json:"guest"` // the guest's name, when Tailscale gives one
	Created time.Time   `json:"created"`
	Joined  *time.Time  `json:"joined,omitempty"`
	Ended   *time.Time  `json:"ended,omitempty"`
	Moves   []string    `json:"moves"`
	Times   []time.Time `json:"times"`
	Winner  string      `json:"winner,omitempty"` // sente, gote, or empty for a draw
	Reason  string      `json:"reason,omitempty"` // mate, stuck, resign, perpetual, repetition

	rev   int
	plies []position // after 0, 1, 2... moves
	here  map[string]int
}

type games struct {
	mu      sync.Mutex
	dir     string
	engine  *engine // its own, so that a long proof elsewhere does not hold up a move
	byID    map[string]*game
	changed chan struct{} // closed and replaced at every change
}

var (
	errNoGame  = errors.New("there is no such game")
	errTurn    = errors.New("it is not your turn")
	errEnded   = errors.New("this game has ended")
	errTooMany = errors.New("too many open games: finish or resign some first")
)

const maxOpen = 50

func openGames(dir string, e *engine) (*games, error) {
	g := &games{dir: filepath.Join(dir, "games"), engine: e, byID: map[string]*game{}, changed: make(chan struct{})}
	if err := os.MkdirAll(g.dir, 0o700); err != nil {
		return nil, err
	}
	names, err := filepath.Glob(filepath.Join(g.dir, "*.json"))
	if err != nil {
		return nil, err
	}
	for _, name := range names {
		b, err := os.ReadFile(name)
		var x game
		if err == nil {
			err = json.Unmarshal(b, &x)
		}
		if err != nil || x.ID == "" || x.Token == "" {
			log.Printf("skipped the game file %s: %v", name, err)
			continue
		}
		x.here = map[string]int{}
		g.byID[x.ID] = &x
	}
	return g, nil
}

func other(side string) string {
	if side == "sente" {
		return "gote"
	}
	return "sente"
}

func (x *game) turn() string {
	if len(x.Moves)%2 == 0 {
		return "sente"
	}
	return "gote"
}

func (g *games) create(side string) (*game, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	open := 0
	for _, x := range g.byID {
		if x.Ended == nil {
			open++
		}
	}
	if open >= maxOpen {
		return nil, errTooMany
	}
	if side != "sente" && side != "gote" {
		side = []string{"sente", "gote"}[rand.Text()[0]%2]
	}
	x := &game{ID: strings.ToLower(rand.Text()[:12]), Token: rand.Text(), Owner: side, Created: time.Now().UTC(), Moves: []string{}, Times: []time.Time{}, here: map[string]int{}}
	if err := g.save(x); err != nil {
		return nil, err
	}
	g.byID[x.ID] = x
	return x, nil
}

// save writes the game and wakes everyone who waits. Call it with the lock held.
func (g *games) save(x *game) error {
	if err := writeFile(filepath.Join(g.dir, x.ID+".json"), x); err != nil {
		return err
	}
	g.wake(x)
	return nil
}

func (g *games) wake(x *game) {
	x.rev++
	close(g.changed)
	g.changed = make(chan struct{})
}

// seat finds the game and the side of whoever asks: the guest by the link's token, the owner by the game's id.
func (g *games) seat(id, token string, owner bool) (*game, string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if token != "" {
		for _, x := range g.byID {
			if x.Token == token {
				return x, other(x.Owner), nil
			}
		}
		return nil, "", errNoGame
	}
	x := g.byID[id]
	if x == nil || !owner {
		return nil, "", errNoGame
	}
	return x, x.Owner, nil
}

// positions makes sure the game's positions are known, after a restart too. Call it with the lock held.
func (g *games) positions(x *game) error {
	for n := len(x.plies); n <= len(x.Moves); n++ {
		p, err := g.engine.position("", x.Moves[:n])
		if err != nil {
			return err
		}
		x.plies = append(x.plies, p)
	}
	return nil
}

type gameView struct {
	ID       string     `json:"id"`
	Token    string     `json:"token,omitempty"` // for the owner, to share
	You      string     `json:"you"`
	Opponent string     `json:"opponent"`
	Joined   bool       `json:"joined"`
	Here     bool       `json:"here"` // the other player has the game open now
	Created  time.Time  `json:"created"`
	Ended    *time.Time `json:"ended,omitempty"`
	Moves    []string   `json:"moves"`
	Winner   string     `json:"winner"`
	Reason   string     `json:"reason"`
	Rev      int        `json:"rev"`
	Position *position  `json:"position,omitempty"`
}

func (x *game) view(side string) gameView {
	v := gameView{ID: x.ID, You: side, Joined: x.Joined != nil, Here: x.here[other(side)] > 0, Created: x.Created, Ended: x.Ended,
		Moves: slices.Clone(x.Moves), Winner: x.Winner, Reason: x.Reason, Rev: x.rev}
	if side == x.Owner {
		v.Token, v.Opponent = x.Token, x.Guest
	}
	if v.Opponent == "" {
		v.Opponent = "Your opponent"
	}
	if len(x.plies) > len(x.Moves) {
		v.Position = &x.plies[len(x.Moves)]
	}
	return v
}

// watch returns the game once it is newer than since, or after a while anyway.
func (g *games) watch(ctx context.Context, x *game, side, name string, since int) (gameView, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.positions(x); err != nil {
		return gameView{}, err
	}
	if side != x.Owner && x.Joined == nil {
		now := time.Now().UTC()
		x.Joined, x.Guest = &now, name
		if err := g.save(x); err != nil {
			return gameView{}, err
		}
	}
	if x.here[side]++; x.here[side] == 1 {
		g.wake(x)
	}
	// Leave a moment after the answer: the page asks again at once.
	defer time.AfterFunc(4*time.Second, func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		if x.here[side]--; x.here[side] == 0 {
			g.wake(x)
		}
	})
	timeout := time.After(25 * time.Second)
	for x.rev == since {
		changed := g.changed
		g.mu.Unlock()
		var stop bool
		select {
		case <-changed:
		case <-timeout:
			stop = true
		case <-ctx.Done():
			stop = true
		}
		g.mu.Lock()
		if stop {
			break
		}
	}
	return x.view(side), nil
}

func (g *games) move(x *game, side, move string, ply int) (gameView, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if x.Ended != nil {
		return gameView{}, errEnded
	}
	if x.turn() != side || ply != len(x.Moves) {
		return gameView{}, errTurn
	}
	if err := g.positions(x); err != nil {
		return gameView{}, err
	}
	if !slices.Contains(x.plies[len(x.Moves)].Legal, move) {
		return gameView{}, errIllegal
	}
	next, err := g.engine.position("", append(slices.Clone(x.Moves), move))
	if err != nil {
		return gameView{}, err
	}
	before := *x
	now := time.Now().UTC()
	x.Moves, x.Times, x.plies = append(slices.Clone(x.Moves), move), append(slices.Clone(x.Times), now), append(slices.Clone(x.plies), next)
	if winner, reason := x.result(); reason != "" {
		x.Winner, x.Reason, x.Ended = winner, reason, &now
	}
	if err := g.save(x); err != nil { // not on disk: not played
		x.Moves, x.Times, x.plies, x.Winner, x.Reason, x.Ended = before.Moves, before.Times, before.plies, before.Winner, before.Reason, before.Ended
		return gameView{}, err
	}
	return x.view(side), nil
}

func (g *games) resign(x *game, side string) (gameView, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if x.Ended != nil {
		return gameView{}, errEnded
	}
	now := time.Now().UTC()
	x.Winner, x.Reason, x.Ended = other(side), "resign", &now
	if err := g.save(x); err != nil {
		x.Winner, x.Reason, x.Ended = "", "", nil
		return gameView{}, err
	}
	return x.view(side), nil
}

// result of the position on the board: nobody can move, or it stands there for the fourth time.
func (x *game) result() (winner, reason string) {
	n := len(x.Moves)
	now := x.plies[n]
	if len(now.Legal) == 0 {
		if now.Check {
			return other(x.turn()), "mate"
		}
		return other(x.turn()), "stuck"
	}
	first, times := -1, 0
	for i, p := range x.plies {
		if bare(p.SFEN) == bare(now.SFEN) {
			if times++; first < 0 {
				first = i
			}
		}
	}
	if times < 4 {
		return "", ""
	}
	// A draw, unless one side gave check with every move in between: that side loses. Sente makes the odd plies.
	always := func(odd int) bool {
		for i := first + 1; i <= n; i++ {
			if i%2 == odd && !x.plies[i].Check {
				return false
			}
		}
		return true
	}
	if always(1) {
		return "gote", "perpetual"
	}
	if always(0) {
		return "sente", "perpetual"
	}
	return "", "repetition"
}

// list gives the owner all games, newest first.
func (g *games) list() []gameView {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := []gameView{}
	for _, x := range g.byID {
		v := x.view(x.Owner)
		v.Position = nil
		out = append(out, v)
	}
	slices.SortFunc(out, func(a, b gameView) int { return b.Created.Compare(a.Created) })
	return out
}

// export is every game as kept, without the links.
func (g *games) export() []game {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := []game{}
	for _, x := range g.byID {
		c := *x
		c.Token = ""
		out = append(out, c)
	}
	slices.SortFunc(out, func(a, b game) int { return a.Created.Compare(b.Created) })
	return out
}
