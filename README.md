# Ahiru trainer

Learn the Duck shogi opening (アヒル戦法) and play it against Fairy-Stockfish on this Mac.
Open it from App Home, or at port 8447 of this Mac's Tailscale address. Only the owner's Tailscale account gets in.

- **Learn the order**: your ten moves as sente or gote, with or without hints.
- **Play a game**: four opponent strengths. The next Duck move is marked, with a warning when it ignores a threat.

## Develop

```sh
./build-engine.sh                 # once: builds Fairy-Stockfish from its release tag into bin/
go test ./...                     # rules, the move order, engine replies, sign-in
go build -o bin/ahiru . && node e2e.mjs   # browser test (uses Minimaton's Playwright)
bin/ahiru -local -addr 127.0.0.1:18769    # a copy without the Tailscale sign-in
```

After a change, build and restart it from App Home (Stop, then Start).

The engine is the rulebook: legal moves, check and mate come from it (`engine.go`). The move order is `static/steps.json`.
Fairy-Stockfish is GPL-3.0 and is not part of this repository. Check its licence before distributing a build.
