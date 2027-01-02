// The move recorder and the puzzles from your own mistakes. Only your own server has them: it keeps and analyses the games.
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10) }
const MATE = 99000
const WON = { won: 'you won', lost: 'you lost', draw: 'a draw' }
const score = (n) => (n >= MATE ? 'you have a forced mate' : n <= -MATE ? 'your opponent has a forced mate' : `${n >= 0 ? '+' : '−'}${(Math.abs(n) / 100).toFixed(1)} for you`)

export function make({ $, S, prefs, save, ask, show, run, draw, pretty, choose, finished, finish, wait, turnNow, newTurn, START, PAUSE }) {
  const page = crypto.randomUUID()
  const empty = () => ({ id: '', rev: 0, by: page, opponent: '', side: 'sente', result: '', date: today(), moves: [] })
  const other = (g) => g.opponent || 'an unnamed opponent'

  const record = {
    both: true, // you move the pieces of both sides
    game: empty(), at: 0, games: [], before: null, problem: '', work: Promise.resolve(), timer: 0,
    title() { const g = this.game; return g.moves.length || g.id ? `Against ${other(g)} · you were ${g.side}` : 'Record a game: move the pieces of both sides' },
    async begin() {
      newTurn()
      this.before = null; this.problem = ''; this.loading = true
      Object.assign(S, { over: true, note: '', busy: false, selected: '' })
      draw()
      const draft = prefs.draft
      try { this.games = await ask('api/recorded', {}) } catch (error) { this.problem = `Your games did not load (${error.message}).` }
      this.loading = false
      if (prefs.mode !== 'record') return
      const kept = this.games.find((g) => g.id === (draft ? draft.id : prefs.recorded))
      this.game = draft ? { ...empty(), ...draft } : kept ? { ...kept, by: page } : empty() // a draft was sent before, maybe: it keeps its sender
      if (draft) this.keep()
      this.follow()
      return this.go(this.game.moves.length)
    },
    /** The position after the first n moves. */
    go(n) {
      const { moves } = this.game
      this.at = Math.max(0, Math.min(n, moves.length))
      S.me = this.game.side === 'gote' ? 'w' : 'b'
      S.over = false
      return run(async (fresh) => { const at = this.at, p = await ask('api/position', { moves: moves.slice(0, at) }); if (fresh()) show(p, moves[at - 1]) })
    },
    /** A move at the end goes on with the game. Earlier, it corrects the move there; later moves stay if they still fit. */
    async move(move) {
      const old = this.game.moves, n = this.at
      if (old[n] === move) return this.go(n + 1)
      this.before = { moves: old, at: n }
      let moves = [...old.slice(0, n), move], note = ''
      if (n < old.length) {
        const all = [...moves, ...old.slice(n + 1)], cut = old.length - n - 1
        S.busy = true; draw()
        const mark = turnNow()
        try { await ask('api/position', { moves: all }); if (mark !== turnNow()) return; moves = all; if (cut) note = `Corrected. The ${cut} later ${cut === 1 ? 'move' : 'moves'} still fit, so ${cut === 1 ? 'it stays' : 'they stay'}.` } catch {
          if (mark !== turnNow()) return
          if (cut) note = `Corrected. The ${cut} later ${cut === 1 ? 'move does' : 'moves do'} not fit any more and ${cut === 1 ? 'is' : 'are'} gone. Press Undo to get them back.`
        }
      }
      this.change({ moves })
      await this.go(n + 1)
      S.note = note
      if (!S.legal.length && !this.game.result && this.at === moves.length) this.change({ result: (S.pos.side === S.me) ? 'lost' : 'won' })
      draw()
    },
    canUndo() { return Boolean(this.before) },
    undo() { const { moves, at } = this.before; this.before = null; this.change({ moves }); return this.go(at) },
    cut() { this.before = { moves: this.game.moves, at: this.at }; this.change({ moves: this.game.moves.slice(0, this.at) }); return this.go(this.at) },
    change(part) {
      const other = part.moves || (part.side && part.side !== this.game.side)
      this.game = { ...this.game, ...part }
      if (other) Object.assign(this.game, { analysis: undefined, busy: false }) // the analysis was of another game
      if (!this.game.moves.length) { // nothing to keep yet; an earlier version stays as it was
        if (!this.game.id) { prefs.draft = null; save(); return }
        S.note = 'The board is empty. The saved game stays as it was until you make a move.'
        return
      }
      this.keep()
    },
    /** Saves the newest state, one save after the other. Until the Mac has it, this browser keeps it. */
    keep() {
      const game = this.game
      game.id ||= crypto.randomUUID().replaceAll('-', '') // our own, so that a save sent twice is one game
      const plain = () => ({ id: game.id, rev: game.rev, by: game.by, opponent: game.opponent, side: game.side, result: game.result, date: game.date || today(), moves: game.moves })
      prefs.draft = plain(); save()
      clearTimeout(this.timer)
      this.work = this.work.then(async () => {
        if (this.game !== game) return // a newer state is behind this one in the queue
        try {
          const saved = await ask('api/recorded/save', { game: plain() })
          this.problem = ''
          // Other games are opened only after this, so a newer state here is of the same game.
          Object.assign(this.game, { id: saved.id, rev: saved.rev })
          if (this.game === game) { game.analysis = saved.analysis; prefs.draft = null } else Object.assign(prefs.draft, { id: saved.id, rev: saved.rev })
          prefs.recorded = saved.id; save()
          this.games = [{ ...saved }, ...this.games.filter((g) => g.id !== saved.id)].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1))
        } catch (error) {
          if (/another device/.test(error.message)) { prefs.draft = null; save(); this.problem = 'This game was changed on another device. Your last change is not saved: open the game again below.' } else if (/no such game/.test(error.message)) { game.rev = 0; this.timer = setTimeout(() => this.keep(), 500) } else { this.problem = `Not saved yet (${error.message}). This browser keeps it and tries again.`; this.timer = setTimeout(() => this.keep(), 5000) }
        }
        if (prefs.mode === 'record') draw()
      })
    },
    async open(g) { await this.work; this.before = null; this.game = { ...g, by: page }; prefs.recorded = g.id; save(); this.follow(); await this.go(g.moves.length); scrollTo({ top: 0 }) },
    async fresh() { await this.work; if (prefs.draft && this.problem) { S.note = 'The game on the board is not saved yet. Wait for that first.'; return draw() } this.before = null; this.game = empty(); prefs.recorded = ''; save(); return this.go(0) },
    async remove() {
      const g = this.game
      if (!await choose('remove')) return
      await this.work
      try { if (g.id) await ask('api/recorded/delete', { id: g.id }).catch((error) => { if (!/no such game/.test(error.message)) throw error }); // never saved, or already gone
        clearTimeout(this.timer); this.games = this.games.filter((x) => x.id !== g.id); prefs.draft = null; prefs.recorded = ''; save(); this.game = empty(); this.before = null; await this.go(0); S.note = 'The game is deleted.' } catch (error) { S.note = `The game was not deleted (${error.message}).` }
      draw()
    },
    async analyse() {
      await this.work
      if (!this.game.id) return
      try { const v = await ask('api/recorded/analyse', { id: this.game.id }); Object.assign(this.game, { busy: v.busy, done: v.done, total: v.total }); this.follow() } catch (error) { S.note = `The analysis did not start (${error.message}).` }
      draw()
    },
    /** Shows how far the analysis is, until it is done or another game is open. */
    async follow() {
      const { id } = this.game
      if (!id || !this.game.busy || this.following === id) return
      this.following = id
      while (this.game.id === id && this.game.busy && prefs.mode === 'record') {
        await wait(1000)
        try {
          const v = await ask('api/recorded/get', { id })
          if (this.game.id !== id || !this.game.busy) break
          Object.assign(this.game, { busy: v.busy, done: v.done, total: v.total, analysis: v.analysis })
          if (v.problem) S.note = `The analysis stopped (${v.problem}).`
          if (!v.busy) this.games = this.games.map((g) => (g.id === id ? v : g))
        } catch { /* asked again */ }
        draw()
      }
      this.following = ''
    },
    status() {
      const g = this.game, n = g.moves.length
      if (this.problem) return this.problem
      if (this.loading) return 'Loading…'
      if (!n) return 'Play the first move.'
      const who = this.at % 2 ? 'Gote' : 'Sente', here = this.at === n ? `Move ${n + 1}: ${who.toLowerCase()} to play.` : `After move ${this.at} of ${n}. Play another move here to correct move ${this.at + 1}.`
      if (g.busy) return g.done ? `Analysing: position ${g.done} of ${g.total}…` : 'Waiting to be analysed…'
      if (!g.analysis) return S.legal.length ? here : 'The game is over. Press Analyse to look for your mistakes.'
      const m = g.analysis.mistakes, now = m.find((x) => x.ply === this.at - 1)
      if (now) return `${now.mate ? 'You missed a mate' : 'A mistake'}: ${pretty(now.best)} was better${now.reply ? `. ${pretty(now.move)} allows ${pretty(now.reply)}` : ''}.`
      const total = m.length ? `${m.length} ${m.length === 1 ? 'mistake' : 'mistakes'} of yours, marked below.` : 'No big mistake of yours.'
      return this.at === n ? total : `Position ${this.at}: ${score(g.analysis.scores[this.at])}.`
    },
    list() {
      const g = this.game, bad = new Map((g.analysis?.mistakes || []).map((m) => [m.ply, m]))
      return g.moves.map((move, i) => { const m = bad.get(i); return { move, why: m ? `${m.mate ? 'missed mate' : 'mistake'}` : '', wrong: Boolean(m), done: i < this.at, next: i === this.at - 1, them: (i % 2 === 0) !== (g.side === 'sente'), go: () => this.go(i + 1) } })
    },
    listTitle: 'Moves',
    /** The engine's view of the whole game; press it to go to a move. */
    graph(box) {
      const a = this.game.analysis, w = 300, h = 64
      box.hidden = !a
      if (!a) return
      const NS = 'http://www.w3.org/2000/svg', put = (name, attrs, into) => { const e = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); into.append(e); return e }
      const svg = document.createElementNS(NS, 'svg'), x = (n) => 4 + n / (a.scores.length - 1) * (w - 8)
      const y = (n) => h / 2 - (2 / (1 + Math.exp(-n / 600)) - 1) * (h / 2 - 5) // flat where the game is decided
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.setAttribute('role', 'img')
      svg.setAttribute('aria-label', `Who was ahead after each move. Now: ${score(a.scores[this.at])}.`)
      const points = a.scores.map((n, i) => `${x(i).toFixed(1)} ${y(n).toFixed(1)}`)
      put('path', { class: 'area', d: `M${x(0)} ${h / 2}L${points.join('L')}L${x(a.scores.length - 1)} ${h / 2}Z` }, svg)
      put('line', { class: 'even', x1: 0, x2: w, y1: h / 2, y2: h / 2 }, svg)
      put('path', { class: 'curve', d: `M${points.join('L')}` }, svg)
      put('line', { class: 'now', x1: x(this.at), x2: x(this.at), y1: 0, y2: h }, svg)
      for (const m of a.mistakes) put('circle', { class: 'bad', cx: x(m.ply + 1), cy: y(a.scores[m.ply + 1]), r: 3.5 }, svg)
      svg.onclick = (e) => { const r = svg.getBoundingClientRect(); this.go(Math.round(((e.clientX - r.x) / r.width * w - 4) / (w - 8) * (a.scores.length - 1))) }
      box.querySelector('svg')?.remove()
      box.append(svg)
    },
    rows() {
      return this.games.map((g) => ({
        name: `Against ${other(g)}`, when: `${g.date}T12:00`, current: g.id === this.game.id,
        more: [`${g.moves.length} moves`, WON[g.result], g.analysis ? `${g.analysis.mistakes.length} ${g.analysis.mistakes.length === 1 ? 'mistake' : 'mistakes'}` : 'not analysed'].filter(Boolean).join(' · '),
        open: () => this.open(g),
      }))
    },
  }

  const key = (p) => `mistake:${p.game.id}:${p.ply}:${p.move}`
  const mistakes = {
    only: '', all: [], queue: [], puzzle: null, found: '', helped: false, problem: '', loading: false,
    title() { const p = this.puzzle; return p ? `Against ${other(p.game)}, move ${p.ply + 1} · ${this.all.filter((x) => finished(key(x))).length} of ${this.all.length} solved` : 'Puzzles from your own games' },
    async begin(again = false) {
      newTurn()
      const mark = turnNow()
      Object.assign(S, { over: true, legal: [], note: '', busy: false })
      if (!again || !this.puzzle) {
        this.problem = ''; this.loading = true; this.puzzle = null; draw()
        try {
          const games = await ask('api/recorded', {})
          if (mark !== turnNow()) return
          this.all = games.flatMap((game) => (game.analysis?.mistakes || []).map((m) => ({ ...m, game })))
        } catch (error) { if (mark !== turnNow()) return; this.problem = `Your mistakes did not load (${error.message}).` }
        this.loading = false
        // Unsolved ones first. A game analysed or deleted meanwhile changes the list.
        const known = new Map(this.all.map((p) => [key(p), p]))
        this.queue = this.queue.map((p) => known.get(key(p))).filter(Boolean)
        if (!this.queue.length) this.queue = this.all.map((p) => [Math.random() + (finished(key(p)) ? 1 : 0), p]).sort((a, b) => b[0] - a[0]).map(([, p]) => p)
        if (this.only) { // straight from a game: its mistakes first
          this.queue = [...this.queue.filter((p) => p.game.id !== this.only), ...this.all.filter((p) => p.game.id === this.only).reverse()]
          this.only = ''
        }
        this.puzzle = this.queue.pop() || null
      }
      Object.assign(this, { found: '', helped: false })
      if (!this.puzzle) { Object.assign(S, { me: 'b', last: '', check: false }); show({ sfen: START, legal: [], check: false }); S.over = true; return draw() }
      const { game, ply } = this.puzzle
      Object.assign(S, { me: game.side === 'gote' ? 'w' : 'b', over: false })
      record.log?.('begin', { lesson: key(this.puzzle), title: `Against ${other(game)}, move ${ply + 1}`, side: game.side, base: game.moves.slice(0, ply) })
      return run(async (fresh) => {
        for (const n of ply ? [ply - 1, ply] : [0]) {
          const p = await ask('api/position', { moves: game.moves.slice(0, n) })
          if (!fresh()) return
          show(p, game.moves[n - 1]); draw()
          if (n < ply) await wait(PAUSE)
          if (!fresh()) return
        }
      })
    },
    move(move) {
      return run(async (fresh) => {
        const { game, ply } = this.puzzle, a = await ask('api/recorded/try', { id: game.id, ply, move })
        if (!fresh()) return
        record.log?.('move', { move, ok: a.ok, loss: a.loss, allows: a.reply })
        if (!a.ok) { S.note = `${move === this.puzzle.move ? 'That is what you played. It' : pretty(move)} ${a.reply ? `allows ${pretty(a.reply)}` : 'is not good enough'}. Look again.`; return }
        const p = await ask('api/position', { moves: [...game.moves.slice(0, ply), move] })
        if (!fresh()) return
        show(p, move); this.found = move; S.over = true
        if (!this.helped) finish(key(this.puzzle))
        record.log?.('end', { result: this.helped ? 'helped' : 'solved' })
      })
    },
    want() { this.helped = true; return this.puzzle.best },
    answer() { this.helped = true; record.log?.('answer'); return this.move(this.puzzle.best) },
    status() {
      const p = this.puzzle
      if (this.problem) return this.problem
      if (this.loading) return 'Loading…'
      if (!p) return 'No mistakes here yet. In Games, record a game and analyse it. Each big mistake of yours becomes a puzzle.'
      if (!this.found) return p.mate ? 'You missed a forced mate here. Find it.' : 'Your move in the game was a mistake here. Find a better one.'
      return `${this.found === p.best ? 'Yes, the engine’s choice' : 'Good'}. In the game you played ${pretty(p.move)}${p.reply ? `, which allows ${pretty(p.reply)}` : ''}.`
    },
    list: () => [], listTitle: '',
  }
  return { record, mistakes }
}
