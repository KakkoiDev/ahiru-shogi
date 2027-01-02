// Ahiru trainer: learn the Duck opening (アヒル戦法) and play it against Fairy-Stockfish on this Mac.
// Served on 127.0.0.1 behind "tailscale serve", and listed on App Home.
package main

import (
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"
)

//go:embed static
var files embed.FS

type level struct{ skill, ms int }

var levels = map[string]level{
	"gentle": {-12, 50},
	"easy":   {-4, 100},
	"club":   {6, 300},
	"strong": {20, 1000},
}

type request struct {
	Moves  []string `json:"moves"`
	Level  string   `json:"level"`
	Move   string   `json:"move"`
	Puzzle int      `json:"puzzle"`
	Mirror bool     `json:"mirror"` // the puzzle with left and right exchanged

	// A game with a friend: the owner names it by id, the guest by the invite link's token.
	ID    string `json:"id"`
	Token string `json:"token"`
	Side  string `json:"side"`
	Since int    `json:"since"`
	Ply   int    `json:"ply"`

	SFEN   string  `json:"sfen"`
	Events []event `json:"events"`

	Game recorded `json:"game"`
}

// pageFiles are what a guest's page needs. They hold nothing private.
var pageFiles = []string{"/app.js", "/style.css", "/icon.svg", "/steps.json", "/lines.json", "/traps.json", "/puzzles.json"}

var sfenShape = regexp.MustCompile(`^(\+?[PLNSGBRKplnsgbrk]|[1-9]|/){9,100} [bw] (-|[0-9PLNSGBRplnsgbr]+) 1$`)

const publicSite = "https://kakkoidev.github.io"

type app struct {
	engine   *engine
	games    *games
	records  *records
	recorder *recorder
	login    string // the owner's Tailscale account; empty: no check (tests)
	site     string // the public page's origin: it may add to the history, and nothing else
}

func (a *app) owner(r *http.Request) bool {
	return a.login == "" || r.Header.Get("Tailscale-User-Login") == a.login
}

func newApp(path, data, login string) (*app, error) {
	if err := os.MkdirAll(data, 0o700); err != nil {
		return nil, err
	}
	records, err := openRecords(data)
	if err != nil {
		return nil, err
	}
	games, err := openGames(data, &engine{path: path})
	if err != nil {
		return nil, err
	}
	e := &engine{path: path}
	recorder, err := openRecorder(data, &engine{path: path}, e)
	if err != nil {
		return nil, err
	}
	return &app{engine: e, games: games, records: records, recorder: recorder, login: login, site: publicSite}, nil
}

func (a *app) close() {
	a.engine.close()
	a.games.engine.close()
	a.recorder.close()
}

func (a *app) handler() http.Handler {
	e := a.engine
	static, err := fs.Sub(files, "static")
	if err != nil {
		log.Fatal(err)
	}
	puzzles, err := loadPuzzles()
	if err != nil {
		log.Fatal(err)
	}
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json")
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServerFS(static))
	// Invite links: the page for one game.
	mux.HandleFunc("GET /g/{token}", func(w http.ResponseWriter, r *http.Request) {
		if _, _, err := a.games.seat("", r.PathValue("token"), false); err != nil {
			http.Error(w, "This game link does not work. Ask for a new one.", http.StatusNotFound)
			return
		}
		http.ServeFileFS(w, r, static, "index.html")
	})
	call := func(path string, limit int64, f func(*http.Request, request) (any, error)) {
		mux.HandleFunc("POST "+path, func(w http.ResponseWriter, r *http.Request) {
			var q request
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit)).Decode(&q); err != nil {
				http.Error(w, "Bad request.", http.StatusBadRequest)
				return
			}
			out, err := f(r, q)
			code := 0
			switch {
			case errors.Is(err, errIllegal):
				code = http.StatusUnprocessableEntity
			case errors.Is(err, errRequest):
				code = http.StatusBadRequest
			case errors.Is(err, errNoGame):
				code = http.StatusNotFound
			case errors.Is(err, errTurn), errors.Is(err, errEnded), errors.Is(err, errTooMany), errors.Is(err, errRev):
				code = http.StatusConflict
			}
			if code != 0 {
				http.Error(w, err.Error(), code)
				return
			}
			if err != nil {
				log.Print(err)
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(out)
		})
	}
	api := func(path string, f func(request) (any, error)) {
		call(path, 32<<10, func(_ *http.Request, q request) (any, error) { return f(q) })
	}
	// The three calls a guest may make, each with the link's token.
	seat := func(path string, f func(*http.Request, request, *game, string) (any, error)) {
		call(path, 4<<10, func(r *http.Request, q request) (any, error) {
			x, side, err := a.games.seat(q.ID, q.Token, a.owner(r))
			if err != nil {
				return nil, err
			}
			return f(r, q, x, side)
		})
	}
	seat("/api/game/watch", func(r *http.Request, q request, x *game, side string) (any, error) {
		return a.games.watch(r.Context(), x, side, r.Header.Get("Tailscale-User-Name"), q.Since)
	})
	seat("/api/game/move", func(_ *http.Request, q request, x *game, side string) (any, error) {
		return a.games.move(x, side, q.Move, q.Ply)
	})
	seat("/api/game/resign", func(_ *http.Request, _ request, x *game, side string) (any, error) {
		return a.games.resign(x, side)
	})
	api("/api/games/new", func(q request) (any, error) {
		x, err := a.games.create(q.Side)
		if err != nil {
			return nil, err
		}
		return map[string]string{"id": x.ID}, nil
	})
	api("/api/games", func(request) (any, error) { return a.games.list(), nil })
	call("/api/record", 1<<20, func(_ *http.Request, q request) (any, error) {
		return map[string]bool{"saved": true}, a.records.add(q.Events)
	})
	api("/api/records", func(request) (any, error) { return a.records.all(), nil })
	mux.HandleFunc("GET /api/export", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Disposition", `attachment; filename="ahiru-history.json"`)
		_ = json.NewEncoder(w).Encode(map[string]any{"exported": time.Now().UTC(), "events": a.records.all(), "games": a.games.export(), "recorded": a.recorder.list()})
	})
	// Games put in by hand, their analysis, and the puzzles from the owner's mistakes.
	api("/api/recorded", func(request) (any, error) { return a.recorder.list(), nil })
	api("/api/recorded/get", func(q request) (any, error) { return a.recorder.get(q.ID) })
	api("/api/recorded/save", func(q request) (any, error) { return a.recorder.save(q.Game) })
	api("/api/recorded/delete", func(q request) (any, error) { return map[string]bool{"deleted": true}, a.recorder.remove(q.ID) })
	api("/api/recorded/analyse", func(q request) (any, error) { return a.recorder.analyse(q.ID) })
	api("/api/recorded/try", func(q request) (any, error) { return a.recorder.try(q.ID, q.Ply, q.Move) })
	api("/api/position", func(q request) (any, error) { return e.position("", q.Moves) })
	api("/api/reply", func(q request) (any, error) {
		l, ok := levels[q.Level]
		if !ok {
			l = levels["easy"]
		}
		m, err := e.reply(q.Moves, l.skill, l.ms)
		return map[string]string{"move": m}, err
	})
	api("/api/advice", func(q request) (any, error) { return e.advise(q.Moves, q.Move, 400) })
	// A puzzle after the solver's last move: is it still a forced mate, and what does the defence play?
	api("/api/mate", func(q request) (any, error) {
		p, ok := puzzles[q.Puzzle]
		if !ok {
			return nil, errIllegal
		}
		return e.judge(p.view(q.Mirror), q.Moves)
	})
	api("/api/mate/view", func(q request) (any, error) {
		p, ok := puzzles[q.Puzzle]
		if !ok {
			return nil, errIllegal
		}
		return e.position(p.view(q.Mirror).SFEN, q.Moves)
	})
	// A recorded puzzle, from the position kept with it: a new puzzle set does not change old records.
	api("/api/replay", func(q request) (any, error) {
		if !sfenShape.MatchString(q.SFEN) {
			return nil, errIllegal
		}
		return e.position(puzzle{SFEN: q.SFEN}.view(q.Mirror).SFEN, q.Moves)
	})
	api("/api/mate/line", func(q request) (any, error) {
		p, ok := puzzles[q.Puzzle]
		if !ok {
			return nil, errIllegal
		}
		line, err := e.solve(p.view(q.Mirror), q.Moves)
		return map[string]any{"line": line}, err
	})

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		guest := strings.HasPrefix(r.URL.Path, "/g/") || strings.HasPrefix(r.URL.Path, "/api/game/") || slices.Contains(pageFiles, r.URL.Path)
		if !guest && !a.owner(r) {
			http.Error(w, "Connect through your Tailscale account.", http.StatusForbidden)
			return
		}
		h := w.Header()
		cross := http.NewCrossOriginProtection()
		// The owner's browser may add what was played on the public page. The answer says nothing about the history.
		if r.URL.Path == "/api/record" {
			h.Add("Vary", "Origin")
			if r.Header.Get("Origin") == a.site {
				h.Set("Access-Control-Allow-Origin", a.site)
				if r.Method == http.MethodOptions {
					h.Set("Access-Control-Allow-Methods", "POST")
					h.Set("Access-Control-Allow-Headers", "Content-Type")
					h.Set("Access-Control-Allow-Private-Network", "true")
					w.WriteHeader(http.StatusNoContent)
					return
				}
				_ = cross.AddTrustedOrigin(a.site)
			}
		}
		h.Set("Cache-Control", "no-cache")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer") // the invite link is a key
		connect := "'self'"
		if a.owner(r) {
			connect += " wss:" // a public game finds the other player through public relays
		}
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src "+connect+"; frame-ancestors 'none'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'")
		cross.Handler(mux).ServeHTTP(w, r)
	})
}

func main() {
	home, _ := os.UserHomeDir()
	addr := flag.String("addr", "127.0.0.1:8769", "where to listen")
	path := flag.String("engine", filepath.Join(home, "Code/ahiru/bin/fairy-stockfish"), "the Fairy-Stockfish program")
	data := flag.String("data", filepath.Join(home, "Library/Application Support/Ahiru"), "where games and training are kept")
	local := flag.Bool("local", false, "no Tailscale sign-in check (tests on this Mac only)")
	mineOut := flag.String("mine", "", "make puzzles from new engine games, add them to this file, and stop")
	games := flag.Int("games", 400, "with -mine: how many games")
	limit := flag.Duration("for", 50*time.Second, "with -mine: start no new game after this long")
	site := flag.String("site", publicSite, "the public page that may add to the history")
	both := flag.Bool("both", false, "with -mine: both bots play the Duck, not one")
	flag.Parse()
	if *mineOut != "" {
		if err := mine(*path, *mineOut, *games, *limit, *both); err != nil {
			log.Fatal(err)
		}
		return
	}
	login := os.Getenv("TAILSCALE_LOGIN")
	if *local {
		login = ""
	} else if login == "" {
		log.Fatal("TAILSCALE_LOGIN is required (or -local for tests)")
	}
	a, err := newApp(*path, *data, login)
	if err != nil {
		log.Fatal(err)
	}
	a.site = *site
	s := &http.Server{Addr: *addr, Handler: a.handler(), ReadHeaderTimeout: 5 * time.Second}
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT)
	done := make(chan struct{})
	go func() { <-signals; _ = s.Close(); a.close(); close(done) }()
	log.Printf("Ahiru trainer on http://%s", *addr)
	if err := s.ListenAndServe(); err != http.ErrServerClosed {
		log.Fatal(err)
	}
	<-done
}
