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
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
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
}

func handler(e *engine, login string) http.Handler {
	static, err := fs.Sub(files, "static")
	if err != nil {
		log.Fatal(err)
	}
	puzzles, err := loadPuzzles()
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServerFS(static))
	api := func(path string, f func(request) (any, error)) {
		mux.HandleFunc("POST "+path, func(w http.ResponseWriter, r *http.Request) {
			var q request
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&q); err != nil {
				http.Error(w, "Bad request.", http.StatusBadRequest)
				return
			}
			out, err := f(q)
			if errors.Is(err, errIllegal) {
				http.Error(w, err.Error(), http.StatusUnprocessableEntity)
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
	api("/api/mate/line", func(q request) (any, error) {
		p, ok := puzzles[q.Puzzle]
		if !ok {
			return nil, errIllegal
		}
		line, err := e.solve(p.view(q.Mirror), q.Moves)
		return map[string]any{"line": line}, err
	})

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if login != "" && r.Header.Get("Tailscale-User-Login") != login {
			http.Error(w, "Connect through your Tailscale account.", http.StatusForbidden)
			return
		}
		h := w.Header()
		h.Set("Cache-Control", "no-cache")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		http.NewCrossOriginProtection().Handler(mux).ServeHTTP(w, r)
	})
}

func main() {
	home, _ := os.UserHomeDir()
	addr := flag.String("addr", "127.0.0.1:8769", "where to listen")
	path := flag.String("engine", filepath.Join(home, "Code/ahiru/bin/fairy-stockfish"), "the Fairy-Stockfish program")
	local := flag.Bool("local", false, "no Tailscale sign-in check (tests on this Mac only)")
	mineOut := flag.String("mine", "", "make puzzles from new engine games, write them to this file, and stop")
	games := flag.Int("games", 400, "with -mine: how many games")
	limit := flag.Duration("for", 50*time.Second, "with -mine: start no new game after this long")
	flag.Parse()
	if *mineOut != "" {
		if err := mine(*path, *mineOut, *games, *limit); err != nil {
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
	e := &engine{path: *path}
	s := &http.Server{Addr: *addr, Handler: handler(e, login), ReadHeaderTimeout: 5 * time.Second}
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT)
	done := make(chan struct{})
	go func() { <-signals; _ = s.Close(); e.close(); close(done) }()
	log.Printf("Ahiru trainer on http://%s", *addr)
	if err := s.ListenAndServe(); err != http.ErrServerClosed {
		log.Fatal(err)
	}
	<-done
}
