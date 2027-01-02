# Ahiru trainer

Learn the Duck shogi opening (アヒル戦法) and play it against Fairy-Stockfish, or against a friend.

There are two ways to run it, from the same files:

- **Public page**: https://kakkoidev.github.io/ahiru-shogi/. Everything runs in your browser, the engine too, and your history
  stays there.
- **Your own server**: a small Go program behind `tailscale serve`. Only the owner's Tailscale account gets in, and the
  history of all your devices is kept in one place.

Both can be installed as an app, from the browser's menu or, on an iPhone, with Share and Add to Home Screen. The public
one works offline, except for games with a friend. The other needs your server, and says so when it cannot reach it.

The screens are in four sections: Learn (Order, Lines, Traps), Puzzles (Checkmates, My mistakes), Play (Engine, A friend)
and Games (Record a game, History).

- **Order**: your ten moves as sente or gote, with or without hints.
- **Lines**: five known continuations with the reason for each move. `static/lines.json` names each source.
- **Traps**: traps to set and gotchas to avoid, one decision each (`static/traps.json`).
- **Checkmates**: proven puzzles from games between two bots, one of which, and sometimes both, played the whole Duck before the
  position arose
  (`static/puzzles.json`; the games are in `testdata/puzzle-games.json`). Every move gives check,
  and any move that still mates in time is right.
- **Engine**: a game at four strengths. The next Duck move is marked, with a warning when it ignores a threat.
- **A friend**: a game with a person, by invite link. The link is the other seat. Your own server offers two kinds:
  - *on your Tailscale network*: the server keeps the game. The link opens that one game and nothing else, for anyone
    who has it and can reach the server.
  - *for anyone*: the link opens the public page, and the two browsers talk directly
    ([p2p-core](https://github.com/KakkoiDev/p2p-core), found through public relays). Each side checks the other's moves.
    Moves cross while both have the game open, and the page says how the two are connected. Some mobile and office
    networks block direct links; as on Schness, the public page then tries the owner's relay, which has to list this site.
- **Record a game** (your own server only): put in a game you played elsewhere, moving the pieces of both sides. Go back to
  correct a move, name the opponent, keep or delete each game. **Analyse my game** draws who was ahead and marks your
  mistakes. The arrow keys step through it.
- **My mistakes** (your own server only): those mistakes as puzzles. Any move about as good as the engine's is right.
- **History**: every game and training, with wrong tries, hints and times. Step through them, or download it all.

## What is kept

On the public page: in your browser only. On your own server: in `~/Library/Application Support/Ahiru` (`-data`), readable by the server's user only:

- `records.jsonl`: one event a line (`start`, `move`, `reply`, `undo`, `hint`, `answer`, `level`, `end`), grouped by
  `session`. In a `move`, `ok: false` is a wrong try. Nothing is rewritten.
- `games/<id>.json`: each game with a friend, with the time of every move. `token` is the invite link's key.

- `recorded/<id>.json`: each game put in by hand, with its analysis.

**Download everything** gives all of it in one JSON file, without the keys.

## Develop

```sh
./build-engine.sh                 # once: builds Fairy-Stockfish from its release tag into bin/
go test ./...                     # rules, the move order, engine replies, sign-in
go build -o bin/ahiru . && node e2e.mjs   # browser test (uses Minimaton's Playwright)
node e2e-pages.mjs --relays        # the public page, with its engine compared to the server's
node build-pages.mjs              # the public page alone, into _site/; a push to main publishes it
bin/ahiru -local -addr 127.0.0.1:18769    # a copy without the Tailscale sign-in
```

The tests prove every puzzle again, and check with the engine that each trap's answer is good and its mistake is not.
To add puzzles: `bin/ahiru -mine static/puzzles.json -games 100000 -for 3m`, and with `-both` for games in which
both bots play the Duck. New puzzles are added at the end, because saved progress knows them by number. Delete the file
and `testdata/puzzle-games.json` to start over.

The engine is the rulebook: legal moves, check and mate come from it (`engine.go`; `static/engine.js` in the browser). The move order is `static/steps.json`.

## Licence

GPL-3.0 (`LICENSE`), because the public page includes the browser build of
[Fairy-Stockfish](https://github.com/fairy-stockfish/fairy-stockfish.wasm) (`pages/engine`). p2p-core is MIT
(`static/vendor/p2p-core`).
