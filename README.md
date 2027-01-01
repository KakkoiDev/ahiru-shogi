# Ahiru trainer

Learn the Duck shogi opening (アヒル戦法) and play it against Fairy-Stockfish on this Mac.
Open it from App Home, or at port 8447 of this Mac's Tailscale address. Only the owner's Tailscale account gets in.

- **Order**: your ten moves as sente or gote, with or without hints.
- **Lines**: five known continuations with the reason for each move. `static/lines.json` names each source.
- **Traps**: traps to set and gotchas to avoid, one decision each (`static/traps.json`).
- **Mates**: proven puzzles from engine games that begin with the Duck (`static/puzzles.json`). Every move gives check,
  and any move that still mates in time is right.
- **Play**: a game at four strengths. The next Duck move is marked, with a warning when it ignores a threat.

## Develop

```sh
./build-engine.sh                 # once: builds Fairy-Stockfish from its release tag into bin/
go test ./...                     # rules, the move order, engine replies, sign-in
go build -o bin/ahiru . && node e2e.mjs   # browser test (uses Minimaton's Playwright)
bin/ahiru -local -addr 127.0.0.1:18769    # a copy without the Tailscale sign-in
```

The tests prove every puzzle again, and check with the engine that each trap's answer is good and its mistake is not.
To make a new puzzle set: `bin/ahiru -mine static/puzzles.json -games 100000 -for 3m`. That changes the puzzle numbers,
which saved progress uses.

After a change, build and restart it from App Home (Stop, then Start).

The engine is the rulebook: legal moves, check and mate come from it (`engine.go`). The move order is `static/steps.json`.
Fairy-Stockfish is GPL-3.0 and is not part of this repository. Check its licence before distributing a build.
