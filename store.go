package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// records keeps everything the owner trains and plays, as one event a line in records.jsonl: nothing is rewritten, so
// a crash loses at most the last line, and a later analysis has every wrong try and its time.
type records struct {
	mu   sync.Mutex
	path string
	seen map[string]bool // event ids: a page that did not hear our answer sends its events again
	list []event
}

type event struct {
	ID      string          `json:"id"`
	Session string          `json:"session"` // one game, or one go at a lesson or puzzle
	Kind    string          `json:"kind"`    // learn, line, trap, mate, play
	Ev      string          `json:"ev"`      // start, move, reply, undo, hint, answer, level, end
	At      time.Time       `json:"at"`      // on the player's device
	Saved   time.Time       `json:"saved"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func openRecords(dir string) (*records, error) {
	r := &records{path: filepath.Join(dir, "records.jsonl"), seen: map[string]bool{}}
	f, err := os.Open(r.path)
	if errors.Is(err, os.ErrNotExist) {
		return r, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	s := bufio.NewScanner(f)
	s.Buffer(nil, 1<<20)
	for s.Scan() {
		var e event
		if json.Unmarshal(s.Bytes(), &e) != nil || e.ID == "" {
			continue // a line cut short by a crash
		}
		r.seen[e.ID] = true
		r.list = append(r.list, e)
	}
	return r, s.Err()
}

func (r *records) add(events []event) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	var text []byte
	var fresh []event
	batch := map[string]bool{}
	for _, e := range events {
		if e.ID == "" || e.Session == "" || e.Kind == "" || e.Ev == "" {
			return errors.New("an event is not complete")
		}
		if r.seen[e.ID] || batch[e.ID] {
			continue
		}
		batch[e.ID] = true
		e.Saved = time.Now().UTC()
		line, err := json.Marshal(e)
		if err != nil {
			return err
		}
		text = append(append(text, line...), '\n')
		fresh = append(fresh, e)
	}
	if len(fresh) == 0 {
		return nil
	}
	f, err := os.OpenFile(r.path, os.O_APPEND|os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	// After a line cut short, start on a new one.
	if info, err := f.Stat(); err == nil && info.Size() > 0 {
		last := make([]byte, 1)
		if _, err := f.ReadAt(last, info.Size()-1); err == nil && last[0] != '\n' {
			text = append([]byte{'\n'}, text...)
		}
	}
	if _, err := f.Write(text); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	for _, e := range fresh {
		r.seen[e.ID] = true
	}
	r.list = append(r.list, fresh...)
	return nil
}

func (r *records) all() []event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]event{}, r.list...)
}

// writeFile replaces a file in one step.
func writeFile(path string, v any) error {
	b, err := json.MarshalIndent(v, "", " ")
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".new-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	err = errors.Join(err, f.Sync(), f.Close())
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
