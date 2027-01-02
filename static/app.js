// One board for training, games and replays. The server's engine is the rulebook: it gives the legal moves and judges mates.
// Each mode says what a move does; this file draws the board and passes moves on. "Order" plays only your own moves,
// so its board is kept here.
const $ = (id) => document.getElementById(id)
const KANJI = { P: '歩', L: '香', N: '桂', S: '銀', G: '金', B: '角', R: '飛', K: '玉', '+P': 'と', '+L': '杏', '+N': '圭', '+S': '全', '+B': '馬', '+R': '龍' }
const NAMES = { P: 'pawn', L: 'lance', N: 'knight', S: 'silver', G: 'gold', B: 'bishop', R: 'rook', K: 'king' }
const START = 'lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1'
const KEY = 'ahiru-trainer'
const PAUSE = 750 // before the other side answers in a lesson
const LOSS = 400 // centipawns. In test games ordinary Duck moves cost up to 284; ignoring a bishop attack on the rook cost 747.
const BASE = new URL('.', import.meta.url).pathname
const local = document.documentElement.dataset.engine === 'browser' ? await import('./engine.js') : null // the public page: no server
const isolated = !local || await local.prepare()
const SITE = local ? location.origin + location.pathname : document.documentElement.dataset.site
const guest = !local && location.pathname.match(/^\/g\/(\w+)$/)?.[1] // an invite link: this page is one game, and nothing else
const json = async (name) => (await fetch(BASE + name)).json()
const [steps, lines, traps, puzzles] = await Promise.all(['steps.json', 'lines.json', 'traps.json', 'puzzles.json'].map(json))

// --- what is kept: settings, the game in progress, and what you have finished

const prefs = { mode: 'learn', side: 'sente', level: 'gentle', hints: true, moves: [], line: lines[0].id, trap: traps[0].id, length: 0, hide: false, auto: false, done: {}, game: '', friend: '', recorded: '', draft: null, last: {} }
if (!guest) try { Object.assign(prefs, JSON.parse(localStorage.getItem(KEY)) || {}) } catch { /* a fresh start */ }
const save = () => { if (!guest) try { localStorage.setItem(KEY, JSON.stringify(prefs)) } catch { /* private window */ } }
const finished = (key) => prefs.done[key] === 1
const finish = (key) => { prefs.done[key] = 1; save() }

// --- what the board shows

const S = { me: 'b', pos: parse(START), legal: [], check: false, last: '', selected: '', hint: '', note: '', busy: false, over: false }
let turn = 0 // goes up with every new position, so late answers and replies are dropped
const mode = () => modes[prefs.mode]

const pretty = (m) => (m[1] === '*' ? `${NAMES[m[0]]} to ${m.slice(2)}` : `${m.slice(0, 2)}–${m.slice(2, 4)}${m[4] ? ' promoting' : ''}`)
const owner = (piece) => (piece.replace('+', '') === piece.replace('+', '').toUpperCase() ? 'b' : 'w')
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

function parse(sfen) {
  const [rows, side, hands] = sfen.split(' ')
  const board = {}
  rows.split('/').forEach((row, r) => {
    let file = 9
    for (const [token] of row.matchAll(/\+?[a-z]|\d/gi)) {
      if (/\d/.test(token)) { file -= Number(token); continue }
      board[file + 'abcdefghi'[r]] = token
      file--
    }
  })
  const hand = { b: {}, w: {} }
  if (hands !== '-') {
    for (const [, n, p] of hands.matchAll(/(\d*)([a-z])/gi)) hand[p === p.toUpperCase() ? 'b' : 'w'][p.toUpperCase()] = Number(n || 1)
  }
  return { board, hand, side, sfen }
}
async function ask(path, body) {
  if (local) return local.ask(path, body)
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error((await r.text()).trim() || `HTTP ${r.status}`)
  return r.json()
}
/** Puts a position from the server on the board. */
function show(p, last = '') {
  S.slide = Boolean(last) && parse(p.sfen).board[last.slice(2, 4)] !== S.pos.board[last.slice(2, 4)] // the move just made: show it moving
  Object.assign(S, { pos: parse(p.sfen), legal: p.legal, check: p.check, last, selected: '', hint: '' })
}
/** Runs the steps of a mode; a newer position stops it, and a failure is said instead of thrown. */
async function run(work) {
  const mark = ++turn
  const fresh = () => mark === turn
  S.busy = true; S.note = ''; S.selected = ''; S.hint = ''
  draw()
  try { await work(fresh) } catch (error) { if (fresh()) S.note = `The engine did not answer (${error.message}). Start again or try once more.` }
  if (fresh()) { S.busy = false; draw() }
}

// --- the record: what you do goes to the Mac, for a later analysis. Events wait here until it has them.

const QUEUES = 'ahiru-records', QUEUE = `${QUEUES}:${crypto.randomUUID()}` // one for each tab, so that two do not overwrite each other
let clock = 0 // no two events at the same time, so that their order is known
let mac // mac.js, on the public page: a copy for your own server
const record = {
  session: '', kind: '', start: null, sending: false,
  read() { try { return JSON.parse(localStorage.getItem(QUEUE)) || [] } catch { return [] } },
  write(events) { try { if (events.length) localStorage.setItem(QUEUE, JSON.stringify(events)); else localStorage.removeItem(QUEUE) } catch { /* private window: this page's memory only */ } this.memory = events },
  /** A new go at something. It is kept from the first thing you do, so looking around leaves no trace. */
  begin(kind, data, session = crypto.randomUUID()) { Object.assign(this, { session, kind, start: data && this.event('start', data, session, kind) }); return session },
  event: (ev, data, session, kind) => ({ id: crypto.randomUUID(), session, kind, ev, at: new Date(clock = Math.max(Date.now(), clock + 1)).toISOString(), data }),
  add(ev, data = {}) {
    if (!this.session) return
    const events = this.memory || this.read()
    if (this.start) events.push(this.start)
    this.start = null
    events.push(this.event(ev, data, this.session, this.kind))
    this.write(events)
    this.send()
  },
  /** What an earlier visit, or another tab, could not send yet. Sending twice does no harm: events have ids. */
  async sendOld() {
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith(QUEUES) && k !== QUEUE)) {
      try {
        const text = localStorage.getItem(key), old = JSON.parse(text) || []
        for (let i = 0; i < old.length; i += 200) await ask('api/record', { events: old.slice(i, i + 200) })
        if (localStorage.getItem(key) === text) localStorage.removeItem(key)
      } catch { /* kept for the next visit */ }
    }
  },
  async send() {
    if (this.sending || guest) return
    this.sending = true
    try {
      for (let events = this.memory || this.read(); events.length; events = this.memory || this.read()) {
        const part = events.slice(0, 200)
        await ask('api/record', { events: part })
        const sent = new Set(part.map((e) => e.id))
        this.write((this.memory || this.read()).filter((e) => !sent.has(e.id)))
      }
      mac?.sync()
    } catch { setTimeout(() => this.send(), 15000) } finally { this.sending = false }
  },
}

// --- the order: your ten moves, alone on the board

const learn = {
  title: () => 'Your ten moves, without the opponent’s',
  begin(count = 0, again = true) {
    turn++
    if (again) record.begin('learn', { side: prefs.side, hints: prefs.hints })
    this.at = 0
    Object.assign(S, { me: prefs.side === 'sente' ? 'b' : 'w', pos: parse(START), legal: [], check: false, last: '', selected: '', hint: '', note: '', busy: false, over: false })
    while (this.at < count) this.apply()
    draw()
  },
  apply() {
    const { move } = steps[prefs.side][this.at++]
    S.pos.board[move.slice(2, 4)] = S.pos.board[move.slice(0, 2)]
    delete S.pos.board[move.slice(0, 2)]
    S.last = move
    S.over = this.at >= 10
  },
  move(move) {
    const want = this.next().move
    record.add('move', { move, ok: move === want })
    if (move === want) { S.note = ''; this.apply(); if (S.over) record.add('end', { result: 'done' }) } else S.note = prefs.hints ? `Not yet. Next is ${pretty(want)}.` : 'That is not the next move. Try again, or show the next move.'
    draw(move.slice(2, 4))
  },
  next() { return steps[prefs.side][this.at] },
  status() {
    if (S.over) return 'The Duck is set. Hide the next move and try it from memory, or go on to the lines.'
    return prefs.hints ? `Move ${this.at + 1} of 10: ${pretty(this.next().move)}. ${this.next().why}.` : `Move ${this.at + 1} of 10. What comes next?`
  },
  list() { return steps[prefs.side].map((s, i) => ({ ...s, done: i < this.at, next: s === this.next() && prefs.hints, hidden: !prefs.hints && i >= this.at })) },
  listTitle: 'Your ten moves',
  canUndo() { return this.at > 0 },
  undo() { record.add('undo', { to: this.at - 1 }); this.begin(this.at - 1, false) },
}

// --- lines: a known continuation, move by move, with the reason for each

const line = {
  get lesson() { return lines.find((l) => l.id === prefs.line) || lines[0] },
  items: lines, pick: 'line',
  title() { return this.lesson.title },
  begin() {
    this.at = 0
    record.begin('line', { lesson: this.lesson.id, title: this.lesson.title, side: 'sente', base: this.lesson.start })
    Object.assign(S, { me: 'b', over: false })
    return run((fresh) => this.go(fresh))
  },
  played() { return [...this.lesson.start, ...this.lesson.moves.slice(0, this.at).map((m) => m.move)] },
  mine() { return this.played().length % 2 === 0 },
  /** Shows the position, and plays the opponent's moves until it is your turn. */
  async go(fresh) {
    for (;;) {
      const moves = this.played(), p = await ask('api/position', { moves })
      if (!fresh()) return
      show(p, moves.at(-1))
      if (this.at >= this.lesson.moves.length) { S.over = true; finish(`line:${this.lesson.id}`); record.add('end', { result: 'done' }); return }
      if (this.mine()) return
      draw()
      await wait(PAUSE)
      if (!fresh()) return
      if (this.at) record.add('reply', { move: this.want() })
      this.at++
    }
  },
  move(move) {
    record.add('move', { move, ok: move === this.want() })
    if (move !== this.want()) { S.note = 'This line plays something else here. Try again, or press Hint.'; return draw(move.slice(2, 4)) }
    this.at++
    return run((fresh) => this.go(fresh))
  },
  want() { return this.lesson.moves[this.at]?.move },
  answer() { record.add('answer'); return this.move(this.want()) },
  status() {
    const last = this.lesson.moves[this.at - 1]
    if (S.over) return last.why
    if (S.busy) return last?.why || this.lesson.intro
    return last ? `${last.why} Your move.` : `${this.lesson.intro} Your move.`
  },
  list() { return this.lesson.moves.slice(0, this.at).map((m, i) => ({ ...m, done: true, them: (this.lesson.start.length + i) % 2 === 1 })) },
  listTitle: 'Moves so far',
}

// --- traps and gotchas: one position, one decision

const trap = {
  get lesson() { return traps.find((t) => t.id === prefs.trap) || traps[0] },
  items: traps, pick: 'trap',
  title() { return `${this.lesson.kind === 'trap' ? 'Trap' : 'Gotcha'}: ${this.lesson.title}` },
  begin() {
    this.found = ''
    this.after = 0
    record.begin('trap', { lesson: this.lesson.id, title: this.lesson.title, side: this.lesson.side, base: this.lesson.moves })
    Object.assign(S, { me: this.lesson.side === 'sente' ? 'b' : 'w', over: false })
    // The opponent's last move is played on the board, so that you see what changed.
    return run(async (fresh) => {
      const { moves } = this.lesson
      for (const n of [moves.length - 1, moves.length]) {
        const p = await ask('api/position', { moves: moves.slice(0, n) })
        if (!fresh()) return
        show(p, moves[n - 1])
        draw()
        if (n < moves.length) await wait(PAUSE)
        if (!fresh()) return
      }
    })
  },
  move(move) {
    return run(async (fresh) => {
      const { moves, good, mistake } = this.lesson
      if (!good.includes(move)) {
        const a = await ask('api/advice', { moves, move })
        if (!fresh()) return
        if (move === mistake || a.loss > 90) { record.add('move', { move, ok: false, loss: a.loss, allows: a.reply }); S.note = a.reply ? `${pretty(move)} allows ${pretty(a.reply)}. Look again.` : `${pretty(move)} is not good enough here. Look again.`; return }
      }
      this.found = move
      record.add('move', { move, ok: true })
      // What follows was prepared for the first answer.
      const line = [move, ...(move === good[0] ? this.lesson.after : [])]
      for (let n = 1; n <= line.length; n++) {
        const p = await ask('api/position', { moves: [...moves, ...line.slice(0, n)] })
        if (!fresh()) return
        show(p, line[n - 1]); this.after = n - 1
        if (n > 1) record.add('reply', { move: line[n - 1] })
        S.over = true
        draw()
        if (n < line.length) await wait(PAUSE * 1.4)
        if (!fresh()) return
      }
      finish(`trap:${this.lesson.id}`)
      record.add('end', { result: 'done' })
    })
  },
  want() { return this.lesson.good[0] },
  answer() { record.add('answer'); return this.move(this.want()) },
  status() { return this.found ? `${pretty(this.found)}. ${this.lesson.learned}` : this.lesson.ask },
  list() { return this.found ? [this.found, ...this.lesson.after.slice(0, this.after)].map((move, i) => ({ move, why: '', done: true, them: i % 2 === 1 })) : [] },
  listTitle: 'What happened',
}

// --- mates: proven puzzles; every move has to give check

const mate = {
  key: 'mate', // blind mates are kept apart
  queue: [],
  title() {
    const pool = this.pool()
    return `Puzzle ${this.puzzle.id} · ${pool.filter((p) => finished(`${this.key}:${p.id}`)).length} of ${pool.length} solved`
  },
  pool: () => puzzles.filter((p) => !prefs.length || p.mate === prefs.length),
  begin(again = false) {
    if (!again || !this.puzzle) {
      // Unsolved ones first, in any order. Left and right change at random, so you solve it and do not remember it.
      if (!this.queue.length) {
        const mixed = this.pool().map((p) => [Math.random() + (finished(`${this.key}:${p.id}`) ? 1 : 0), p]).sort((a, b) => b[0] - a[0])
        this.queue = mixed.map(([, p]) => p)
      }
      this.puzzle = this.queue.pop()
      this.mirror = Math.random() < 0.5
    }
    Object.assign(this, { moves: [], helped: false, result: '' })
    record.begin(this.key, { puzzle: this.puzzle.id, sfen: this.puzzle.sfen, mirror: this.mirror, mate: this.puzzle.mate })
    Object.assign(S, { me: this.puzzle.sfen.split(' ')[1], over: false })
    return run(async (fresh) => {
      const v = await ask('api/mate', this.ask([]))
      if (fresh()) show(v.position)
    })
  },
  ask(moves) { return { puzzle: this.puzzle.id, mirror: this.mirror, moves } },
  move(move) {
    return run(async (fresh) => {
      const v = await ask('api/mate', this.ask([...this.moves, move]))
      if (!fresh()) return
      record.add('move', { move, ok: v.ok })
      if (!v.ok) { S.note = v.check ? `${pretty(move)} gives check, but the king gets away.` : `${pretty(move)} does not give check. In these puzzles every move must.`; return }
      if (v.mate) { this.moves = v.moves; show(v.position, move); return this.solved(fresh) }
      // Your move first, then the defence.
      const mine = v.moves.slice(0, -1), p = await ask('api/mate/view', this.ask(mine))
      if (!fresh()) return
      this.moves = mine; show(p, move); draw()
      await wait(PAUSE)
      if (!fresh()) return
      this.moves = v.moves; show(v.position, v.moves.at(-1))
      record.add('reply', { move: v.moves.at(-1) })
    })
  },
  async solved(fresh) {
    S.over = true
    this.result = this.helped ? 'helped' : 'solved'
    record.add('end', { result: this.result })
    if (!this.helped) finish(`${this.key}:${this.puzzle.id}`)
    draw()
    if (prefs.auto && this.key === 'mate') { await wait(1800); if (fresh()) this.begin() }
  },
  async want() { return (await ask('api/mate/line', this.ask(this.moves))).line[0] },
  answer() {
    this.helped = true
    record.add('answer')
    return run(async (fresh) => {
      const { line } = await ask('api/mate/line', this.ask(this.moves))
      for (const move of line) {
        const moves = [...this.moves, move], p = await ask('api/mate/view', this.ask(moves))
        if (!fresh()) return
        this.moves = moves; show(p, move); draw()
        record.add('reply', { move })
        await wait(PAUSE)
        if (!fresh()) return
      }
      S.over = true; this.result = 'shown'; record.add('end', { result: 'shown' })
    })
  },
  length() { const n = this.puzzle.mate; return prefs.hide ? 'Find the mate' : `Mate in ${n} ${n === 1 ? 'move' : 'moves'}` },
  status() {
    if (this.result === 'solved') return 'Checkmate. Well done!'
    if (this.result) return this.result === 'helped' ? 'Checkmate. This one comes back later, without the hint.' : 'That was the mate. This one comes back later.'
    return this.moves.length ? 'Right. Go on: it is still a forced mate.' : `${this.length()}. Every move gives check.`
  },
  list() { return this.moves.map((move, i) => ({ move, why: '', done: true, them: i % 2 === 1 })) },
  listTitle: 'Moves',
  source() { return `From an engine game: ${this.puzzle.source}. Proven against every defence. Shown mirrored half of the time.` },
}

// --- a game against the engine

const play = {
  keys: [], // one "position, check" per move, to see repetition
  end: '',
  title: () => 'A game with the Duck',
  begin(moves = []) {
    Object.assign(S, { me: prefs.side === 'sente' ? 'b' : 'w', over: false })
    this.keys = []
    // A game you come back to goes on in the same record.
    if (moves.length && prefs.game) record.begin('play', null, prefs.game)
    else { prefs.game = record.begin('play', { side: prefs.side, level: prefs.level, base: moves }); save() }
    this.kept = moves.length
    return this.load(moves)
  },
  load(moves) { return run((fresh) => this.go(moves, fresh)) },
  async go(moves, fresh) {
    for (;;) {
      this.keys.length = Math.min(this.keys.length, moves.length + 1)
      for (let n = Math.min(this.keys.length, moves.length); n <= moves.length; n++) {
        const p = await ask('api/position', { moves: moves.slice(0, n) })
        if (!fresh()) return
        this.keys[n] = { at: p.sfen.replace(/ \d+$/, ''), check: p.check }
        if (n === moves.length) show(p, moves.at(-1))
      }
      for (; this.kept < moves.length; this.kept++) record.add(this.kept % 2 === (S.me === 'b' ? 0 : 1) ? 'move' : 'reply', { move: moves[this.kept] })
      prefs.moves = moves; save()
      const before = this.end
      this.end = this.result(); S.over = Boolean(this.end)
      if (this.end && !before) record.add('end', { result: this.end })
      if (S.over) return
      if (S.pos.side === S.me) { S.busy = false; draw(); return this.advise(fresh) }
      draw()
      const { move } = await ask('api/reply', { moves, level: prefs.level })
      if (!fresh()) return
      if (move === 'resign' || move === 'win') { this.end = move === 'resign' ? 'Your opponent resigns. You win!' : 'Your opponent wins.'; S.over = true; record.add('end', { result: this.end }); return }
      moves = [...moves, move]
    }
  },
  result() {
    const mine = S.pos.side === S.me
    if (!S.legal.length) return `${S.check ? 'Checkmate' : 'No legal moves'}. ${mine ? 'Your opponent wins.' : 'You win!'}`
    const now = this.keys.at(-1).at
    const same = this.keys.flatMap((k, i) => (k.at === now ? [i] : []))
    if (same.length < 4) return ''
    // Fourth time: a draw, unless one side gave check on every move in between; that side loses.
    const first = same[0] + 1, cycle = this.keys.slice(first)
    const always = (parity) => cycle.every((k, i) => (first + i) % 2 !== parity || k.check)
    const own = S.me === 'b' ? 1 : 0
    if (always(own)) return 'Perpetual check by you. Your opponent wins.'
    if (always(1 - own)) return 'Perpetual check by your opponent. You win!'
    return 'The same position four times: a draw (sennichite).'
  },
  /** Is the next Duck move safe here, or is there something to answer first? */
  async advise(fresh) {
    const step = this.next()
    if (!step || !prefs.hints) return
    try {
      const a = await ask('api/advice', { moves: prefs.moves, move: step.move })
      if (fresh() && a.loss >= LOSS) S.note = `Look first: ${pretty(step.move)} seems risky here. The engine prefers ${pretty(a.best)}.`
    } catch { /* advice is extra; the game goes on without it */ }
  },
  move(move) { return this.load([...prefs.moves, move]) },
  played: (move) => prefs.moves.some((m, i) => m === move && (i % 2 === 0) === (S.me === 'b')),
  /** The first of the ten moves not yet played that is legal now. */
  next() { return S.over || S.pos.side !== S.me ? undefined : steps[prefs.side].find((s) => !this.played(s.move) && S.legal.includes(s.move)) },
  status() {
    if (S.over) return this.end
    if (S.busy) return S.pos.side === S.me ? 'One moment…' : 'Your opponent is thinking…'
    const step = this.next(), danger = S.check ? 'You are in check. ' : ''
    if (step) return danger + (prefs.hints ? `Your move. Next in the order: ${pretty(step.move)}.` : 'Your move.')
    const left = steps[prefs.side].some((s) => !this.played(s.move))
    return danger + (left ? 'Your move. The rest of the order is not possible right now.' : 'Your move. The Duck is set: look for a rook swing or a weak file.')
  },
  list() { const next = this.next(); return steps[prefs.side].map((s) => ({ ...s, done: this.played(s.move), next: s === next && prefs.hints, hidden: !prefs.hints && !this.played(s.move) })) },
  listTitle: 'Your ten moves',
  canUndo: () => prefs.moves.length >= (S.me === 'b' ? 1 : 2),
  undo() { // back to your own previous turn
    const n = prefs.moves.length, mine = (n % 2 === 0) === (S.me === 'b')
    const to = Math.max(0, n - (mine ? 2 : 1))
    record.add('undo', { to })
    this.kept = to; this.end = ''
    return this.load(prefs.moves.slice(0, to))
  },
}
// --- a game with a friend: the Mac keeps it; this page shows it and waits for the other side

const ENDS = { mate: 'Checkmate', stuck: 'No legal moves', resign: 'Resignation', perpetual: 'Perpetual check', repetition: 'The same position four times' }
const ending = (g) => `${ENDS[g.reason]}. ${!g.winner ? 'A draw.' : g.winner === g.you ? 'You win!' : `${g.opponent} wins.`}`
const view2 = (g) => ({ ...g, opponent: 'Your opponent' })
let pub // public.js, once it is needed
const friends = {
  game: null, games: [], problem: '', net: null,
  key() { return guest ? { token: guest } : { id: prefs.friend } },
  title() { return this.game ? `${this.game.you === 'sente' ? 'You are sente and move first' : 'You are gote and move second'} · against ${this.game.opponent === 'Your opponent' ? 'a friend' : this.game.opponent}` : 'A game with a person' },
  async begin() {
    const mark = ++turn
    record.session = ''
    this.close()
    this.game = null; this.problem = ''
    Object.assign(S, { me: 'b', pos: parse(START), legal: [], check: false, last: '', selected: '', hint: '', note: '', busy: false, over: true })
    draw()
    if (!guest) {
      pub = await import('./public.js')
      try { this.games = [...pub.list(), ...await ask('api/games', {})].sort((a, b) => (a.created < b.created ? 1 : -1)) } catch (error) { this.problem = `The games did not load (${error.message}).` }
      if (mark !== turn) return
      if (!this.games.some((g) => g.id === prefs.friend)) prefs.friend = ''
      draw()
    }
    if (!guest && prefs.friend && pub.isPublic(prefs.friend)) this.connect(mark)
    else if (guest || prefs.friend) this.watch(mark)
  },
  close() { this.net?.close(); this.net = null },
  /** A public game: this browser keeps it and talks to the other one. */
  async connect(mark) {
    try {
      const net = await pub.open(prefs.friend, {
        ask, mode: new URLSearchParams(location.search).get('net') || undefined,
        changed: (g) => { if (mark === turn) { this.problem = g.problem; this.take(g) } },
        log: (g) => {
          if (!record.session) record.begin('friends', g.logged ? null : { side: g.you, where: 'public' }, g.id)
          for (let n = g.logged; n < g.moves.length; n++) record.add((n % 2 ? 'gote' : 'sente') === g.you ? 'move' : 'reply', { move: g.moves[n] })
          if (g.ended) record.add('end', { result: ending(view2(g)) })
        },
      })
      if (mark === turn) this.net = net; else net.close()
    } catch (error) { if (mark === turn) { this.problem = `The game did not open (${error.message}).`; draw() } }
  },
  /** Asks the Mac for news until another screen or game is opened. */
  async watch(mark) {
    for (let since = -1, failed = 0; mark === turn;) {
      try {
        const g = await ask('api/game/watch', { ...this.key(), since })
        if (mark !== turn) return
        since = g.rev; failed = 0; this.problem = ''
        this.take(g)
        if (g.ended) return
      } catch (error) {
        if (mark !== turn) return
        if (/no such game/.test(error.message)) { this.problem = 'This game does not exist any more.'; return draw() }
        this.problem = 'The connection was lost. Trying again…'
        draw()
        await wait(Math.min(15000, 1000 * 2 ** failed++))
      }
    }
  },
  take(g) {
    // Later news can overtake the answer to your own move.
    if (this.game && g.id === this.game.id && g.rev < this.game.rev) return
    const moved = !this.game || this.game.id !== g.id || this.game.moves.length !== g.moves.length
    this.game = g
    this.games = this.games.map((x) => (x.id === g.id ? g : x))
    S.me = g.you === 'sente' ? 'b' : 'w'
    S.over = Boolean(g.ended)
    if (moved) { show(g.position, g.moves.at(-1)); S.note = '' }
    if (S.pos.side !== S.me) S.legal = []
    document.title = !S.over && S.pos.side === S.me ? 'Your move · Ahiru trainer' : 'Ahiru trainer'
    draw()
  },
  async move(move) {
    if (S.pos.side !== S.me) return
    const mark = turn
    S.busy = true; S.note = ''
    draw()
    if (this.game.public) {
      try { if (!this.net) throw new Error('still connecting'); await this.net.move(move) } catch (error) { if (mark === turn) S.note = `That move was not played (${error.message}).` }
    } else try { const g = await ask('api/game/move', { ...this.key(), move, ply: this.game.moves.length }); if (mark === turn) this.take(g) } catch (error) { if (mark === turn) S.note = `That move was not played (${error.message}).` }
    if (mark === turn) { S.busy = false; draw() }
  },
  async create() {
    const side = $('friend-side').value
    prefs.friend = local || $('friend-where').value === 'public' ? pub.create(side) : (await ask('api/games/new', { side })).id
    save()
    await this.begin()
  },
  async resign() {
    if (!await choose('sure')) return
    const mark = turn
    if (this.game.public) return this.net?.resign()
    try { const g = await ask('api/game/resign', this.key()); if (mark === turn) this.take(g) } catch (error) { if (mark === turn) { S.note = error.message; draw() } }
  },
  status() {
    const g = this.game
    if (this.problem) return this.problem
    if (!g) return guest || prefs.friend ? 'Opening the game…' : 'Create a game, then send the link.'
    if (g.ended) return ending(g)
    if (!g.joined) return S.pos.side === S.me ? 'Your move. Your friend has not opened the link yet.' : 'Waiting for your friend to open the link and move.'
    if (S.pos.side === S.me) return S.check ? 'You are in check. Your move.' : 'Your move.'
    return `${g.opponent} is to move${g.here ? '' : ', but does not have the game open'}.`
  },
  /** How the two browsers of a public game are connected now. */
  link() {
    const g = this.game
    if (!g?.public || S.over) return ''
    if (!g.here) return 'Peer to peer: looking for the other player…'
    const { path, rtt } = g.route || {}, time = !rtt ? '' : ` · ${rtt} ms`
    return `${{ 'direct-local': 'Connected directly, on the same network', 'direct-internet': 'Connected directly, browser to browser', relayed: 'Connected through a relay, not directly', server: 'Connected through a relay, not directly', tabs: 'Connected to another tab of this browser' }[path] || 'Connected'}${time}`
  },
  list() { return this.game ? this.game.moves.map((move, i) => ({ move, why: '', done: true, them: (i % 2 === 0) !== (S.me === 'b') })) : [] },
  listTitle: 'Moves',
  rows() {
    return guest ? [] : this.games.map((g) => ({
      name: g.opponent === 'Your opponent' ? 'A friend' : g.opponent, when: g.created, current: g.id === prefs.friend,
      more: (local || !g.public ? '' : 'public · ') + (g.ended ? ending(g) : `${g.moves.length} moves · ${(g.moves.length % 2 === 0) === (g.you === 'sente') ? 'your move' : 'their move'}`),
      open: () => { prefs.friend = g.id; save(); friends.begin() },
    }))
  },
}

// --- history: everything you played and trained, to look at again

const KINDS = { learn: 'Order', line: 'Line', trap: 'Trap', mate: 'Mate', mistake: 'Mistake', flash: 'Flash', follow: 'Follow the moves', blind: 'Blind mate', play: 'Engine game', friends: 'Friend game' }
const RESULTS = { done: 'finished', solved: 'solved', helped: 'solved with help', shown: 'answer shown' }
const history = {
  items_: [], chosen: null, at: 0, filter: '', problem: '', loading: false,
  title() { return this.chosen ? `${KINDS[this.chosen.kind]} · ${new Date(this.chosen.when).toLocaleString()}` : 'Your games and training' },
  async begin() {
    const mark = ++turn
    record.session = ''
    Object.assign(this, { chosen: null, problem: '', loading: true })
    Object.assign(S, { me: 'b', pos: parse(START), legal: [], check: false, last: '', selected: '', hint: '', note: '', busy: false, over: true })
    draw()
    try {
      await record.send()
      const [events, games] = await Promise.all([ask('api/records', {}), ask('api/games', {})])
      if (mark !== turn) return
      this.items_ = [...this.sessions(events), ...games.filter((g) => g.moves.length).map((g) => ({
        kind: 'friends', when: g.created, name: `Against ${g.opponent === 'Your opponent' ? 'a friend' : g.opponent}`, side: g.you, moves: g.moves.map((move) => ({ move })), base: [], more: g.ended ? ending(g) : 'not finished',
      }))].sort((a, b) => (a.when < b.when ? 1 : -1))
    } catch (error) { if (mark === turn) this.problem = `The history did not load (${error.message}).` }
    if (mark === turn) { this.loading = false; draw() }
  },
  /** One entry for each go: the moves that stood, and the wrong tries where they happened. */
  sessions(events) {
    const all = new Map()
    for (const e of events) {
      if (!all.has(e.session)) all.set(e.session, [])
      all.get(e.session).push(e)
    }
    return [...all.values()].filter((list) => list[0].ev === 'start').map((list) => {
      const { kind, at, data } = list[0], moves = []
      let wrong = 0, hints = 0, result = ''
      for (const { ev, data: d } of list.slice(1)) {
        if (ev === 'undo') { const keep = Math.max(0, d.to - (data.base?.length || 0)); while (moves.filter((m) => !m.wrong).length > keep) moves.pop(); result = '' } else if (ev === 'hint') hints++
        else if (ev === 'end') result = RESULTS[d.result] || d.result
        else if (d?.move) { moves.push({ move: d.move, wrong: d.ok === false }); if (d.ok === false) wrong++ }
      }
      const time = Math.round((new Date(list.at(-1).at) - new Date(at)) / 1000)
      const name = kind === 'flash' ? `${data.pieces} ${data.pieces === 1 ? 'piece' : 'pieces'} in ${data.seconds} s` : kind === 'follow' ? `${data.count} ${data.count === 1 ? 'move' : 'moves'} in the head` : kind === 'blind' ? `Puzzle ${data.puzzle} blind, mate in ${data.mate}` : kind === 'mate' ? `Puzzle ${data.puzzle}, mate in ${data.mate}` : kind === 'play' ? `Against the engine (${data.level})` : kind === 'friends' ? 'Against a friend, public page' : data.title || `The ten moves as ${data.side}`
      const more = [result || 'not finished', wrong && `${wrong} wrong ${wrong === 1 ? 'try' : 'tries'}`, hints && `${hints} ${hints === 1 ? 'hint' : 'hints'}`, `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`].filter(Boolean).join(' · ')
      return { kind, when: at, name, more, moves, side: data.side, base: data.base || [], puzzle: data.puzzle, mirror: data.mirror, sfen: data.sfen }
    })
  },
  async open(item) {
    this.chosen = item
    S.me = item.sfen ? item.sfen.split(' ')[1] : item.side === 'gote' ? 'w' : 'b'
    await this.go(0)
    scrollTo({ top: 0 })
  },
  /** Shows the position after the first `at` entries; a wrong try is shown in the list, not played. */
  go(at) {
    const item = this.chosen
    this.at = Math.max(0, Math.min(at, item.moves.length))
    const moves = item.moves.slice(0, this.at).filter((m) => !m.wrong).map((m) => m.move)
    S.over = true
    if (item.kind === 'learn') {
      turn++
      const pos = parse(START)
      for (const m of moves) { pos.board[m.slice(2, 4)] = pos.board[m.slice(0, 2)]; delete pos.board[m.slice(0, 2)] }
      Object.assign(S, { pos, last: moves.at(-1) || '', check: false, legal: [], busy: false })
      return draw()
    }
    if (item.kind === 'flash') { turn++; Object.assign(S, { pos: parse(item.sfen), last: '', check: false, legal: [], busy: false }); return draw() } // some pieces only: nothing for the engine
    return run(async (fresh) => {
      const p = item.sfen ? await ask('api/replay', { sfen: item.sfen, mirror: item.mirror, moves }) : await ask('api/position', { moves: [...item.base, ...moves] })
      if (fresh()) show(p, moves.at(-1) || item.base.at(-1) || '')
    })
  },
  status() {
    if (this.problem) return this.problem
    if (this.loading) return 'Loading…'
    if (!this.chosen) return this.items_.length ? `${this.items_.length} saved. Choose one to see it again.` : 'Nothing here yet. What you play and train from now on is saved.'
    return `${this.chosen.name}: ${this.chosen.more}`
  },
  list() {
    const item = this.chosen
    let ply = item?.base.length || 0
    return item ? item.moves.map((m, i) => {
      const them = item.kind !== 'learn' && (item.sfen ? ply % 2 === 1 : (ply % 2 === 0) !== (S.me === 'b'))
      if (!m.wrong) ply++
      return { move: m.move, why: m.wrong ? 'wrong try' : '', done: i < this.at, next: i === this.at - 1, wrong: m.wrong, them: !m.wrong && them }
    }) : []
  },
  listTitle: 'Moves',
  rows() {
    return this.items_.filter((i) => !this.filter || i.kind === this.filter).slice(0, 200).map((i) => ({ name: i.name, when: i.when, more: i.more, current: i === this.chosen, open: () => this.open(i) }))
  },
}
let memory // memory.js: blindfold training
const modes = { learn, lines: line, traps: trap, mates: mate, play, friends, history }
if (!local && !guest) { // your own server also keeps games you put in by hand
  const own = (await import('./recorder.js')).make({ $, S, prefs, save, ask, show, run, draw, pretty, choose, finished, finish, wait, START, PAUSE, turnNow: () => turn, newTurn: () => { turn++ } })
  own.record.log = (ev, data) => (ev === 'begin' ? record.begin('mistake', data) : record.add(ev, data))
  Object.assign(modes, own)
}
if (!guest) {
  memory = await import('./memory.js')
  Object.assign(modes, memory.make({ S, prefs, save, ask, show, run, draw, parse, record, puzzles, mate, wait, choose, pretty, turnNow: () => turn, newTurn: () => ++turn }))
}
const GROUPS = { learn: ['learn', 'lines', 'traps'], puzzles: ['mates', 'mistakes'], memory: ['flash', 'follow', 'blind'], play: ['play', 'friends'], games: ['record', 'history'] }
const groupOf = (name) => Object.keys(GROUPS).find((g) => GROUPS[g].includes(name))
/** Whose pieces can be moved now: yours, or in the recorder those of the side to move. */
const mover = () => (mode().both ? S.pos.side : S.me)

// --- moving

async function press(target) { // a square such as 5h, or a hand piece such as P*
  if (mode().press) return mode().press(target)
  if (S.busy || S.over || (prefs.mode === 'friends' && S.pos.side !== S.me)) return
  const piece = S.pos.board[target]
  const own = target[1] === '*' || (piece && owner(piece) === mover())
  if (!S.selected || own) {
    S.selected = own && S.selected !== target ? target : ''
    S.hint = ''
    return draw(target)
  }
  const move = S.selected + target
  S.selected = ''
  if (prefs.mode === 'learn') return learn.move(move)
  const plain = S.legal.includes(move), promoted = S.legal.includes(move + '+')
  if (!plain && !promoted) { S.note = S.check ? 'You are in check: that move does not answer it.' : 'That move is not legal.'; return draw(target) }
  let plus = promoted ? '+' : ''
  if (plain && promoted) {
    const mark = turn
    plus = await choose('promote')
    if (plus === null || mark !== turn) return draw(target)
  }
  await mode().move(move + plus)
}
/** The value of the button pressed in a dialog; null when it was closed without one. */
function choose(id) {
  const box = $(id)
  return new Promise((done) => {
    let answer = null
    for (const b of box.querySelectorAll('button')) b.onclick = () => { answer = b.value; box.close() }
    box.onclose = () => done(answer)
    box.showModal()
  })
}
/** First the piece, then, asked again, the whole move. */
async function hint() {
  const mark = turn
  try {
    const want = await mode().want()
    if (mark !== turn || S.busy || S.over) return
    if (prefs.mode === 'mates') mate.helped = true
    S.selected = ''
    const from = want.slice(0, 2)
    S.note = S.hint === from ? `Play ${pretty(want)}.` : want[1] === '*' ? `Look at the ${NAMES[want[0]]} in your hand.` : `Look at the ${NAMES[S.pos.board[from].at(-1).toUpperCase()]} on ${from}.`
    S.hint = from
    record.add('hint', { move: want })
  } catch (error) { if (mark === turn) S.note = `No hint this time (${error.message}).` }
  draw()
}

// --- drawing

function pieceNode(piece) {
  const node = document.createElement('span')
  node.className = `piece${piece[0] === '+' ? ' prom' : ''}${owner(piece) === S.me ? '' : ' them'}`
  node.lang = 'ja'
  node.textContent = KANJI[piece.toUpperCase()]
  node.ariaHidden = 'true'
  return node
}
function drawBoard(focus) {
  const files = [9, 8, 7, 6, 5, 4, 3, 2, 1], ranks = [...'abcdefghi']
  if (S.me === 'w') { files.reverse(); ranks.reverse() }
  const step = prefs.hints && !S.busy && !S.selected ? mode().next?.() : undefined
  const targets = new Set(S.selected && !S.blind ? S.legal.filter((m) => m.startsWith(S.selected)).map((m) => m.slice(2, 4)) : [])
  const label = (t) => { const s = document.createElement('span'); s.className = 'label'; s.textContent = t; s.ariaHidden = 'true'; return s }
  const nodes = [...files.map(label), label('')]
  for (const rank of ranks) {
    for (const file of files) {
      const at = file + rank, piece = S.blind ? undefined : S.pos.board[at], b = document.createElement('button')
      b.type = 'button'; b.className = 'sq'; b.dataset.at = at
      b.ariaLabel = piece ? `${at}, ${owner(piece) === S.me ? 'your' : "opponent's"} ${piece[0] === '+' ? 'promoted ' : ''}${NAMES[piece.at(-1).toUpperCase()]}` : S.blind ? at : `${at}, empty`
      if (piece) b.append(pieceNode(piece))
      const mark = (name, on) => on && b.classList.add(name)
      if (mode().wrong?.(at)) { mark('miss', true); b.ariaLabel += ', wrong in your answer' }
      mark('last', !S.blind && S.last && (S.last.slice(2, 4) === at || S.last.slice(0, 2) === at))
      mark('from', step?.move.slice(0, 2) === at); mark('to', step?.move.slice(2, 4) === at)
      mark('hint', S.hint === at); mark('sel', S.selected === at); mark('can', targets.has(at))
      mark('check', S.check && piece?.toUpperCase() === 'K' && owner(piece) === S.pos.side)
      b.onclick = () => press(at)
      nodes.push(b)
    }
    nodes.push(label(rank))
  }
  $('board').replaceChildren(...nodes)
  slide()
  $('board').ariaBusy = String(S.busy)
  if (focus) $('board').querySelector(`[data-at="${focus}"]`)?.focus({ preventScroll: true })
}
/** The last move slides to its square once, so that you see what moved. */
function slide() {
  const at = (sq) => $('board').querySelector(`[data-at="${sq}"]`), to = S.slide && at(S.last.slice(2, 4)), piece = to?.firstChild
  S.slide = false
  if (!piece || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const from = at(S.last.slice(0, 2)) // none for a drop
  const a = from?.getBoundingClientRect(), b = to.getBoundingClientRect()
  piece.animate(from ? [{ translate: `${a.x - b.x}px ${a.y - b.y}px` }, { translate: '0 0' }] : [{ scale: 1.5, opacity: 0.3 }, { scale: 1, opacity: 1 }], { duration: 170, easing: 'ease-out' })
}
function drawHand(id, side) {
  const box = $(id), me = side === S.me, moves = side === mover(), entries = Object.entries(S.pos.hand[side])
  box.hidden = prefs.mode === 'learn'
  if (S.blind) return drawBlindHand(box, me)
  const edit = mode().state === 'build' && mode().hold
  const label = document.createElement('span')
  label.className = 'whose'
  label.textContent = `${me ? 'Your' : "Opponent's"} hand${entries.length ? '' : ': empty'}`
  box.classList.toggle('full', entries.length > 0)
  box.classList.toggle('miss', Boolean(mode().wrongHand?.(side)))
  box.replaceChildren(label, ...entries.map(([p, n]) => {
    const b = document.createElement('button')
    b.type = 'button'; b.disabled = !moves && !edit; b.ariaLabel = edit ? `${n} ${NAMES[p]} in ${me ? 'your' : "opponent's"} hand, press to take one away` : `${n} ${NAMES[p]} in hand`
    if (moves && !edit) b.ariaPressed = String(S.selected === p + '*' || S.hint === p + '*')
    const piece = pieceNode(side === 'b' ? p : p.toLowerCase())
    piece.classList.remove('them')
    b.append(piece)
    if (n > 1) { const c = document.createElement('small'); c.textContent = n; b.append(c) }
    b.onclick = () => (edit ? mode().hold(side, p) : press(p + '*'))
    return b
  }))
  if (!edit) return
  const add = document.createElement('button')
  add.type = 'button'; add.className = 'add'; add.textContent = '+'; add.disabled = mode().brush === 'K'
  add.ariaLabel = `Add a ${NAMES[mode().brush]} to ${me ? 'your' : "the opponent's"} hand`
  add.onclick = () => { mode().hold(side); $(id).querySelector('.add').focus({ preventScroll: true }) }
  box.append(add)
}
/** On the hidden board: every kind you could drop, without saying what is there. */
function drawBlindHand(box, me) {
  const label = document.createElement('span')
  label.className = 'whose'; label.textContent = prefs.mode !== 'blind' ? '' : me ? 'Drop' : 'The pieces are hidden'
  box.classList.toggle('full', me && prefs.mode === 'blind'); box.classList.remove('miss')
  box.replaceChildren(label, ...(me && prefs.mode === 'blind' ? [...'RBGSNLP'] : []).map((p) => {
    const b = document.createElement('button'), piece = pieceNode(S.me === 'b' ? p : p.toLowerCase())
    b.type = 'button'; b.ariaLabel = `Drop a ${NAMES[p]}`; b.ariaPressed = String(S.selected === p + '*'); b.disabled = S.busy
    b.append(piece); b.onclick = () => press(p + '*')
    return b
  }))
}
/** The pieces to place: theirs above, yours below, and promoted ones. */
function drawPalette(m) {
  const box = $('palette'), at = [...box.querySelectorAll('button')].indexOf(document.activeElement), on = Boolean(m.editing?.())
  box.hidden = !m.editing
  if (box.hidden) return
  const button = (content, label, pressed, go) => { const b = document.createElement('button'); b.type = 'button'; b.append(content); b.ariaLabel = label; b.ariaPressed = String(on && pressed); b.disabled = !on; b.onclick = go; return b }
  const row = (mine) => ['K', 'R', 'B', 'G', 'S', 'N', 'L', 'P'].map((k) => {
    const up = m.promoted && !'KG'.includes(k), piece = (up ? '+' : '') + k
    return button(pieceNode((S.me === 'b') === mine ? piece : piece.toLowerCase()), `${mine ? 'Your' : "Opponent's"} ${up ? 'promoted ' : ''}${NAMES[k]}`, m.state === 'build' && m.brush === k && m.mine === mine, () => m.choose(k, mine))
  })
  box.replaceChildren(...row(false), button('成', 'Promoted pieces', m.promoted, () => m.flip()), ...row(true))
  box.querySelectorAll('button')[8].className = 'flip'
  if (at >= 0) box.querySelectorAll('button')[at]?.focus({ preventScroll: true })
}
function drawOwnButtons(m) {
  const box = $('own-buttons'), had = box.contains(document.activeElement)
  box.replaceChildren(...(m.buttons?.() || []).map((x) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = x.text; b.className = x.primary ? 'primary' : ''; b.disabled = Boolean(x.off); b.onclick = x.go; return b }))
  if (had) box.querySelector('button:not(:disabled)')?.focus({ preventScroll: true })
}
function setText(node, text) { if (node.textContent !== text) node.textContent = text }
function draw(focus) {
  const m = mode(), name = prefs.mode, drill = ['lines', 'traps', 'mates', 'mistakes'].includes(name), rec = name === 'record' ? modes.record : null
  const group = groupOf(name), inside = [...document.querySelectorAll('[data-mode]')].filter((b) => GROUPS[group].includes(b.dataset.mode))
  for (const b of document.querySelectorAll('[data-group]')) b.ariaPressed = String(b.dataset.group === group)
  for (const b of document.querySelectorAll('[data-mode]')) { b.ariaPressed = String(b.dataset.mode === name); b.hidden = !inside.includes(b) }
  document.querySelector('.sub').classList.toggle('lone', inside.length < 2)
  document.body.classList.toggle('no-board', (name === 'history' && !history.chosen) || (name === 'friends' && !friends.game && !guest) || (name === 'mistakes' && !m.puzzle))
  document.body.dataset.screen = name
  placeControls()
  for (const box of document.querySelectorAll('[data-for]')) box.hidden = !box.dataset.for.split(' ').includes(name)
  drawBoard(focus)
  drawHand('hand-top', S.me === 'b' ? 'w' : 'b')
  drawHand('hand-bottom', S.me)
  drawPalette(m); drawOwnButtons(m)
  setText($('title'), m.title())
  setText($('status'), m.status())
  $('status').classList.toggle('good', drill && S.over && name !== 'mistakes' ? mate.result !== 'shown' || name !== 'mates' : name === 'mistakes' ? Boolean(m.found) : Boolean(m.good?.()))
  $('advice').hidden = !S.note; setText($('advice'), S.note)
  // Before the end of a lesson: hint, answer, skip. After it: the next one, or this one again.
  $('next').hidden = !drill || !S.over || (name === 'mistakes' && !m.puzzle)
  $('hint').hidden = $('answer').hidden = $('skip').hidden = !drill || S.over
  $('hint').disabled = $('answer').disabled = S.busy
  $('undo').hidden = !m.undo; setText($('undo'), rec ? 'Undo' : 'Take back'); $('undo').disabled = !m.canUndo?.()
  $('new').hidden = (!drill && !m.undo) || Boolean(rec) || (name === 'mistakes' && !m.puzzle)
  $('copy').hidden = name !== 'play'; setText($('new'), name === 'play' ? 'New game' : 'Restart')
  $('resign').hidden = name !== 'friends' || S.over || !friends.game?.moves.length
  const replay = name === 'history' && history.chosen
  $('walk').hidden = !replay && !(rec && (rec.game.moves.length || rec.at))
  for (const id of ['analyse', 'train', 'cut', 'remove-game', 'record-new', 'graph']) if ($(id)) $(id).hidden = !rec
  if (rec) {
    const g = rec.game, n = g.moves.length
    $('back').disabled = S.busy || rec.at === 0; $('forward').disabled = S.busy || rec.at >= n
    // Only what makes sense now.
    $('analyse').hidden = n < 2 || Boolean(g.analysis); $('analyse').disabled = Boolean(g.busy); setText($('analyse'), g.busy ? 'Analysing…' : 'Analyse my game')
    $('train').hidden = !g.analysis?.mistakes.length
    $('undo').hidden = !rec.canUndo()
    $('cut').hidden = rec.at >= n; $('cut').disabled = S.busy
    $('remove-game').hidden = $('record-new').hidden = !n && !g.id
    rec.graph($('graph'))
    for (const [id, value] of [['rec-opponent', g.opponent], ['rec-side', g.side], ['rec-result', g.result], ['rec-date', g.date]]) if ($(id) !== document.activeElement) $(id).value = value
  }
  if (replay) { $('back').disabled = history.at === 0; $('forward').disabled = history.at >= history.chosen.moves.length }
  $('first').disabled = $('back').disabled; $('last').disabled = $('forward').disabled
  $('friend-new').classList.toggle('primary', !friends.game || S.over)
  const g = name === 'friends' && !S.over ? friends.game : null, invite = g?.token ? `${location.origin}/g/${g.token}` : g?.public && !g.guest ? pub.link(SITE, g) : ''
  $('invite').hidden = !invite
  if (invite) { $('link').value = invite; $('reach').textContent = g.public ? PUBLIC : TAILNET }
  $('filter').value = history.filter
  $('side').value = prefs.side; $('level').value = prefs.level; $('hints').checked = prefs.hints
  if (memory) {
    const own = prefs.memory
    if (m.level) { if (!$('mem-level').options.length) $('mem-level').append(...Array.from({ length: 40 }, (_, i) => new Option(i + 1, i + 1))); $('mem-level').value = m.level }
    for (const [id, key] of [['mem-seconds', 'seconds'], ['mem-look', 'look'], ['mem-answer', 'answer'], ['mem-voice', 'voice']]) $(id).value = String(own[key])
  }
  $('length').value = String(prefs.length); $('hide').checked = prefs.hide; $('auto').checked = prefs.auto
  if (m.items) {
    const kinds = { trap: 'Traps to set', gotcha: 'Gotchas to avoid' }
    const option = (l) => new Option(`${finished(`${m.pick}:${l.id}`) ? '✓ ' : ''}${l.title}`, l.id)
    const groups = Object.entries(kinds).map(([kind, label]) => { const g = document.createElement('optgroup'); g.label = label; g.append(...m.items.filter((l) => l.kind === kind).map(option)); return g })
    $('lesson').replaceChildren(...(m.items[0].kind ? groups : m.items.map(option)))
    $('lesson').value = m.lesson.id
  }
  setText($('link-state'), name === 'friends' ? friends.link() : '')
  const source = $('source')
  source.hidden = !(m.source || m.lesson?.url)
  if (m.lesson?.url) {
    const a = document.createElement('a')
    a.href = m.lesson.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = m.lesson.source
    source.replaceChildren('Line from ', a, '. Explanations are ours.')
  } else if (m.source) setText(source, m.source())
  const list = m.list()
  $('list-title').hidden = !list.length; setText($('list-title'), m.listTitle)
  const compact = ['record', 'history', 'friends', 'mates', 'follow', 'blind'].includes(name) && name + list.length !== 'history0'
  $('steps').classList.toggle('compact', compact)
  $('steps').replaceChildren(...list.map((s, i) => {
    const li = document.createElement('li')
    li.className = `${s.next ? 'next' : s.done ? 'done' : ''}${s.them ? ' theirs' : ''}${s.wrong ? ' wrong' : ''}`
    if (s.next) li.ariaCurrent = 'step'
    const mark = document.createElement('span'), move = document.createElement('b'), why = document.createElement('span')
    mark.textContent = !drill && !rec && m.undo && s.done ? '✓' : i + 1
    move.textContent = s.hidden ? '?' : pretty(s.move); why.textContent = s.hidden ? '' : s.why
    if (s.go) { const b = document.createElement('button'); b.type = 'button'; b.textContent = move.textContent; b.disabled = S.busy; b.onclick = s.go; move.replaceChildren(b) }
    li.append(mark, move, why)
    return li
  }))
  // In a long game, keep the move on the board in sight, without moving the page.
  const now = compact && $('steps').querySelector('.next')
  if (now) { const box = $('steps'), y = now.offsetTop - box.offsetTop; if (y < box.scrollTop || y + now.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = y - box.clientHeight / 2 }
  drawRows(m.rows?.() || [])
}
const TAILNET = 'Whoever has this link plays the other side. It opens only this game, on a device that can reach this Mac over Tailscale.'
const PUBLIC = 'Whoever has this link plays the other side, from anywhere and without an account. Your two browsers talk directly, so moves arrive while you both have the game open; what you play alone is sent when you meet again. Some mobile and office networks block direct links, and there the game cannot connect. Each of you can see the other\'s internet address.'
function drawRows(rows) {
  const box = $('rows'), at = [...box.children].indexOf(document.activeElement)
  box.replaceChildren(...rows.map((r) => {
    const b = document.createElement('button'), name = document.createElement('span'), when = document.createElement('small'), more = document.createElement('small')
    b.type = 'button'; if (r.current) b.ariaCurrent = 'true'
    name.textContent = r.name; when.textContent = new Date(r.when).toLocaleDateString(); more.textContent = r.more
    b.append(name, when, more)
    b.onclick = r.open
    return b
  }))
  box.children[at]?.focus({ preventScroll: true })
}

// --- on a phone: the settings of a board screen are in a sheet, so that the board and its buttons fill the screen

const SHEET = ['learn', 'lines', 'traps', 'mates', 'flash', 'follow', 'blind', 'play']
const small = matchMedia('(max-width: 600px), (min-width: 601px) and (max-width: 960px) and (max-height: 500px)')
const controls = document.querySelector('.controls'), sheet = $('options')
function placeControls() {
  const inSheet = small.matches && !guest && SHEET.includes(prefs.mode)
  $('gear').hidden = !inSheet
  if (inSheet !== sheet.contains(controls)) { if (inSheet) sheet.append(controls); else { sheet.close(); $('list-title').before(controls) } }
}
const openSheet = () => { if (!$('gear').hidden) sheet.showModal() }
small.addEventListener('change', () => draw())
$('gear').onclick = openSheet
$('title').onclick = () => { if (mode().items) openSheet() } // the name of the lesson; the button does the same
$('options-done').onclick = () => sheet.close()
sheet.addEventListener('change', (e) => { if (e.target.matches('select')) sheet.close() }) // show what it did
for (const box of document.querySelectorAll('dialog')) box.addEventListener('click', (e) => { // beside it: close without an answer
  const r = box.getBoundingClientRect()
  if (e.target === box && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) box.close()
})

// --- controls

function nextLesson() {
  const m = mode()
  if (m.items) { prefs[m.pick] = m.items[(m.items.indexOf(m.lesson) + 1) % m.items.length].id; save() }
  m.begin()
}
function openMode(name) {
  if (name === prefs.mode) return
  friends.close()
  prefs.mode = name; prefs.last = { ...prefs.last, [groupOf(name)]: name }; save()
  document.title = 'Ahiru trainer'
  scrollTo(0, 0)
  enter()
}
for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => openMode(b.dataset.mode)
// A section opens where you left it.
for (const b of document.querySelectorAll('[data-group]')) b.onclick = () => { const g = b.dataset.group, last = prefs.last[g]; if (g !== groupOf(prefs.mode)) openMode(modes[last] ? last : GROUPS[g].find((name) => modes[name])) }
const enter = () => { memory?.quiet(); S.blind = false; return start() }
const start = () => (prefs.mode === 'play' ? play.begin(prefs.moves) : mode().begin()) // back to the game in progress
$('next').onclick = $('skip').onclick = nextLesson
$('hint').onclick = hint
$('answer').onclick = () => mode().answer()
$('new').onclick = () => (['mates', 'mistakes'].includes(prefs.mode) ? mode().begin(true) : mode().begin())
$('undo').onclick = () => mode().undo()
const steps_ = (by) => () => { const m = prefs.mode === 'record' ? modes.record : history; return m.go(m.at + by) }
$('back').onclick = steps_(-1)
$('forward').onclick = steps_(1)
$('first').onclick = steps_(-1e4)
$('last').onclick = steps_(1e4)
// Arrow keys step through a game; Escape lets go of a piece.
addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest('input, select, dialog')) return
  const id = { ArrowLeft: 'back', ArrowRight: 'forward', Home: 'first', End: 'last' }[e.key]
  if (id && !$('walk').hidden) { e.preventDefault(); if (!$(id).disabled) $(id).click() } else if (e.key === 'Escape' && S.selected) { S.selected = ''; draw() }
})
if (modes.record) {
  const own = modes.record
  $('analyse').onclick = () => own.analyse()
  $('train').onclick = () => { modes.mistakes.only = own.game.id; openMode('mistakes') }
  $('cut').onclick = () => own.cut()
  $('remove-game').onclick = () => own.remove()
  $('record-new').onclick = () => own.fresh()
  for (const [id, name] of [['rec-opponent', 'opponent'], ['rec-side', 'side'], ['rec-result', 'result'], ['rec-date', 'date']]) $(id).onchange = (e) => { own.change({ [name]: e.target.value }); if (name === 'side') own.go(own.at); else draw() }
}
$('filter').onchange = (e) => { history.filter = e.target.value; draw() }
$('resign').onclick = () => friends.resign()
$('friend-new').onclick = async () => { try { await friends.create() } catch (error) { S.note = `The game was not created (${error.message}).`; draw() } }
$('share').onclick = async (e) => {
  const button = e.currentTarget
  try { await navigator.clipboard.writeText($('link').value); button.textContent = 'Copied' } catch { $('link').select(); button.textContent = 'Copy it by hand' }
  setTimeout(() => { button.textContent = 'Copy link' }, 1500)
}
if (navigator.share && matchMedia('(pointer: coarse)').matches) {
  $('send').hidden = false
  $('send').onclick = () => navigator.share({ title: 'A game of shogi', url: $('link').value }).catch(() => {}) // closed without sending
}
$('lesson').onchange = (e) => { prefs[mode().pick] = e.target.value; save(); mode().begin() }
$('length').onchange = (e) => { prefs.length = Number(e.target.value); save(); mate.queue = []; if (modes.blind) modes.blind.queue = []; mode().begin() }
// A new time or level starts over; how the moves are told, and how you answer, counts from the next time.
for (const [id, key, restart] of [['mem-seconds', 'seconds', true], ['mem-look', 'look', true], ['mem-answer', 'answer', false], ['mem-voice', 'voice', false]]) $(id).onchange = (e) => { prefs.memory[key] = isNaN(e.target.value) ? e.target.value : Number(e.target.value); save(); if (restart) mode().begin(); else draw() }
$('mem-level').onchange = (e) => { mode().setLevel(Number(e.target.value)); mode().begin() }
$('hide').onchange = (e) => { prefs.hide = e.target.checked; save(); draw() }
$('auto').onchange = (e) => { prefs.auto = e.target.checked; save() }
$('side').onchange = (e) => { prefs.side = e.target.value; prefs.moves = []; save(); mode().begin() }
$('level').onchange = (e) => { prefs.level = e.target.value; save(); record.add('level', { level: prefs.level }) }
$('hints').onchange = async (e) => {
  prefs.hints = e.target.checked; S.note = ''; save(); draw()
  if (prefs.mode !== 'play' || S.busy || S.over) return
  const mark = turn
  await play.advise(() => mark === turn)
  draw()
}
$('copy').onclick = async (e) => {
  const text = `position startpos${prefs.moves.length ? ' moves ' + prefs.moves.join(' ') : ''}`
  const button = e.currentTarget
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied' } catch { button.textContent = 'Could not copy' }
  setTimeout(() => { button.textContent = 'Copy position' }, 1500)
}
if (!SITE) $('friend-where').querySelector('[value=public]').remove() // no public page to send a friend to
if (guest) {
  prefs.mode = 'friends'
  document.body.classList.add('guest')
} else record.sendOld()
if (local) {
  for (const o of document.querySelectorAll('[data-server]')) o.remove()
  $('export').onclick = async (e) => {
    e.preventDefault()
    const url = URL.createObjectURL(new Blob([JSON.stringify({ exported: new Date().toISOString(), events: await ask('api/records', {}) })], { type: 'application/json' }))
    Object.assign(document.createElement('a'), { href: url, download: 'ahiru-history.json' }).click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  }
  $('where-kept').textContent = 'Everything runs in your browser, and your history stays in it. Clearing this site\'s data deletes it.'
  mac = await import('./mac.js')
  mac.start({ $, choose, local })
  const invited = async () => {
    const id = (pub = await import('./public.js')).fromLink(location.hash)
    if (!id) return false
    window.history.replaceState(null, '', location.pathname + location.search) // the game is kept; the link is a key
    Object.assign(prefs, { mode: 'friends', friend: id }); save()
    return true
  }
  addEventListener('hashchange', async () => { mac.fromLink(); if (await invited()) enter() })
  await invited()
  if (!isolated) $('broken').hidden = false
}
if (!local && !guest && SITE) { // the public page can save here too; this link tells it where
  const a = document.createElement('a')
  a.href = `${SITE}#mac=${location.origin}`; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Save what I play on the public page here too'
  $('where-kept').replaceChildren(a)
}
// --- as an installed app

const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
if (guest) document.querySelector('link[rel=manifest]').remove() // one game is not an app to keep
else {
  const wanted = new URLSearchParams(location.search).get('open') // from the app icon's menu
  if (wanted) {
    if (modes[wanted] && !location.hash) { prefs.mode = wanted; prefs.last = { ...prefs.last, [groupOf(wanted)]: wanted }; save() }
    window.history.replaceState(null, '', location.pathname)
  }
  if (!local) navigator.serviceWorker?.register('/sw.js').catch(() => { /* it only says that the Mac is away */ })
  else if (installed) navigator.storage?.persist?.() // the history is only here: ask the browser to keep it
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    $('install').hidden = false
    $('install-now').onclick = async () => { await e.prompt(); $('install').hidden = true } // it can be asked once
  })
  addEventListener('appinstalled', () => { $('install').hidden = true })
  if (!installed && navigator.standalone === false) { $('install').hidden = $('install-how').hidden = false; $('install-now').hidden = true } // iPhone and iPad have no install button
  if (local) watchUpdates()
}
/** A new build of the public page waits until the person wants it, so that a game is not interrupted. */
async function watchUpdates() {
  const worker = navigator.serviceWorker, reg = await worker?.getRegistration()
  if (!reg) return
  const offer = () => {
    if (!reg.waiting || !worker.controller) return
    $('update').hidden = false
    $('update-now').onclick = () => { worker.addEventListener('controllerchange', () => location.reload(), { once: true }); reg.waiting?.postMessage('update') }
  }
  offer()
  reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', offer))
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}) }) // an installed app can stay open for days
}
if (!modes[prefs.mode]) prefs.mode = 'learn'
enter()
