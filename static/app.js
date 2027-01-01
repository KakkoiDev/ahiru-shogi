// One board, five kinds of training. The server's engine is the rulebook: it gives the legal moves and judges mates.
// Each mode says what a move does; this file draws the board and passes moves on. "Order" plays only your own moves,
// so its board is kept here.
const $ = (id) => document.getElementById(id)
const KANJI = { P: '歩', L: '香', N: '桂', S: '銀', G: '金', B: '角', R: '飛', K: '玉', '+P': 'と', '+L': '杏', '+N': '圭', '+S': '全', '+B': '馬', '+R': '龍' }
const NAMES = { P: 'pawn', L: 'lance', N: 'knight', S: 'silver', G: 'gold', B: 'bishop', R: 'rook', K: 'king' }
const START = 'lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1'
const KEY = 'ahiru-trainer'
const PAUSE = 750 // before the other side answers in a lesson
const LOSS = 400 // centipawns. In test games ordinary Duck moves cost up to 284; ignoring a bishop attack on the rook cost 747.
const json = async (name) => (await fetch(name)).json()
const [steps, lines, traps, puzzles] = await Promise.all(['steps.json', 'lines.json', 'traps.json', 'puzzles.json'].map(json))

// --- what is kept: settings, the game in progress, and what you have finished

const prefs = { mode: 'learn', side: 'sente', level: 'gentle', hints: true, moves: [], line: lines[0].id, trap: traps[0].id, length: 0, hide: false, auto: false, done: {} }
try { Object.assign(prefs, JSON.parse(localStorage.getItem(KEY)) || {}) } catch { /* a fresh start */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)) } catch { /* private window */ } }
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
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error((await r.text()).trim() || `HTTP ${r.status}`)
  return r.json()
}
/** Puts a position from the server on the board. */
function show(p, last = '') {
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

// --- the order: your ten moves, alone on the board

const learn = {
  title: () => 'Your ten moves, without the opponent’s',
  begin(count = 0) {
    turn++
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
    if (move === want) { S.note = ''; this.apply() } else S.note = prefs.hints ? `Not yet. Next is ${pretty(want)}.` : 'That is not the next move. Try again, or show the next move.'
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
  undo() { this.begin(this.at - 1) },
}

// --- lines: a known continuation, move by move, with the reason for each

const line = {
  get lesson() { return lines.find((l) => l.id === prefs.line) || lines[0] },
  items: lines, pick: 'line',
  title() { return this.lesson.title },
  begin() {
    this.at = 0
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
      if (this.at >= this.lesson.moves.length) { S.over = true; finish(`line:${this.lesson.id}`); return }
      if (this.mine()) return
      draw()
      await wait(PAUSE)
      if (!fresh()) return
      this.at++
    }
  },
  move(move) {
    if (move !== this.want()) { S.note = 'This line plays something else here. Try again, or press Hint.'; return draw(move.slice(2, 4)) }
    this.at++
    return run((fresh) => this.go(fresh))
  },
  want() { return this.lesson.moves[this.at]?.move },
  answer() { return this.move(this.want()) },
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
        if (move === mistake || a.loss > 90) { S.note = a.reply ? `${pretty(move)} allows ${pretty(a.reply)}. Look again.` : `${pretty(move)} is not good enough here. Look again.`; return }
      }
      this.found = move
      // What follows was prepared for the first answer.
      const line = [move, ...(move === good[0] ? this.lesson.after : [])]
      for (let n = 1; n <= line.length; n++) {
        const p = await ask('api/position', { moves: [...moves, ...line.slice(0, n)] })
        if (!fresh()) return
        show(p, line[n - 1]); this.after = n - 1
        S.over = true
        draw()
        if (n < line.length) await wait(PAUSE * 1.4)
        if (!fresh()) return
      }
      finish(`trap:${this.lesson.id}`)
    })
  },
  want() { return this.lesson.good[0] },
  answer() { return this.move(this.want()) },
  status() { return this.found ? `${pretty(this.found)}. ${this.lesson.learned}` : this.lesson.ask },
  list() { return this.found ? [this.found, ...this.lesson.after.slice(0, this.after)].map((move, i) => ({ move, why: '', done: true, them: i % 2 === 1 })) : [] },
  listTitle: 'What happened',
}

// --- mates: proven puzzles; every move has to give check

const mate = {
  queue: [],
  title() {
    const pool = this.pool()
    return `Puzzle ${this.puzzle.id} · ${pool.filter((p) => finished(`mate:${p.id}`)).length} of ${pool.length} solved`
  },
  pool: () => puzzles.filter((p) => !prefs.length || p.mate === prefs.length),
  begin(again = false) {
    if (!again || !this.puzzle) {
      // Unsolved ones first, in any order. Left and right change at random, so you solve it and do not remember it.
      if (!this.queue.length) {
        const mixed = this.pool().map((p) => [Math.random() + (finished(`mate:${p.id}`) ? 1 : 0), p]).sort((a, b) => b[0] - a[0])
        this.queue = mixed.map(([, p]) => p)
      }
      this.puzzle = this.queue.pop()
      this.mirror = Math.random() < 0.5
    }
    Object.assign(this, { moves: [], helped: false, result: '' })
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
      if (!v.ok) { S.note = v.check ? `${pretty(move)} gives check, but the king gets away.` : `${pretty(move)} does not give check. In these puzzles every move must.`; return }
      if (v.mate) { this.moves = v.moves; show(v.position, move); return this.solved(fresh) }
      // Your move first, then the defence.
      const mine = v.moves.slice(0, -1), p = await ask('api/mate/view', this.ask(mine))
      if (!fresh()) return
      this.moves = mine; show(p, move); draw()
      await wait(PAUSE)
      if (!fresh()) return
      this.moves = v.moves; show(v.position, v.moves.at(-1))
    })
  },
  async solved(fresh) {
    S.over = true
    this.result = this.helped ? 'helped' : 'solved'
    if (!this.helped) finish(`mate:${this.puzzle.id}`)
    draw()
    if (prefs.auto) { await wait(1800); if (fresh()) this.begin() }
  },
  async want() { return (await ask('api/mate/line', this.ask(this.moves))).line[0] },
  answer() {
    this.helped = true
    return run(async (fresh) => {
      const { line } = await ask('api/mate/line', this.ask(this.moves))
      for (const move of line) {
        const moves = [...this.moves, move], p = await ask('api/mate/view', this.ask(moves))
        if (!fresh()) return
        this.moves = moves; show(p, move); draw()
        await wait(PAUSE)
        if (!fresh()) return
      }
      S.over = true; this.result = 'shown'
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
      prefs.moves = moves; save()
      this.end = this.result(); S.over = Boolean(this.end)
      if (S.over) return
      if (S.pos.side === S.me) { S.busy = false; draw(); return this.advise(fresh) }
      draw()
      const { move } = await ask('api/reply', { moves, level: prefs.level })
      if (!fresh()) return
      if (move === 'resign' || move === 'win') { this.end = move === 'resign' ? 'Your opponent resigns. You win!' : 'Your opponent wins.'; S.over = true; return }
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
    return this.load(prefs.moves.slice(0, Math.max(0, n - (mine ? 2 : 1))))
  },
}
const modes = { learn, lines: line, traps: trap, mates: mate, play }

// --- moving

async function press(target) { // a square such as 5h, or a hand piece such as P*
  if (S.busy || S.over) return
  const piece = S.pos.board[target]
  const own = target[1] === '*' || (piece && owner(piece) === S.me)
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
    plus = await choosePromotion()
    if (plus === null || mark !== turn) return draw(target)
  }
  await mode().move(move + plus)
}
function choosePromotion() {
  const box = $('promote')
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
    mate.helped = true
    S.selected = ''
    const from = want.slice(0, 2)
    S.note = S.hint === from ? `Play ${pretty(want)}.` : want[1] === '*' ? `Look at the ${NAMES[want[0]]} in your hand.` : `Look at the ${NAMES[S.pos.board[from].at(-1).toUpperCase()]} on ${from}.`
    S.hint = from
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
  const targets = new Set(S.selected ? S.legal.filter((m) => m.startsWith(S.selected)).map((m) => m.slice(2, 4)) : [])
  const label = (t) => { const s = document.createElement('span'); s.className = 'label'; s.textContent = t; s.ariaHidden = 'true'; return s }
  const nodes = [...files.map(label), label('')]
  for (const rank of ranks) {
    for (const file of files) {
      const at = file + rank, piece = S.pos.board[at], b = document.createElement('button')
      b.type = 'button'; b.className = 'sq'; b.dataset.at = at
      b.ariaLabel = piece ? `${at}, ${owner(piece) === S.me ? 'your' : "opponent's"} ${piece[0] === '+' ? 'promoted ' : ''}${NAMES[piece.at(-1).toUpperCase()]}` : `${at}, empty`
      if (piece) b.append(pieceNode(piece))
      const mark = (name, on) => on && b.classList.add(name)
      mark('last', S.last && (S.last.slice(2, 4) === at || S.last.slice(0, 2) === at))
      mark('from', step?.move.slice(0, 2) === at); mark('to', step?.move.slice(2, 4) === at)
      mark('hint', S.hint === at); mark('sel', S.selected === at); mark('can', targets.has(at))
      mark('check', S.check && piece?.toUpperCase() === 'K' && owner(piece) === S.pos.side)
      b.onclick = () => press(at)
      nodes.push(b)
    }
    nodes.push(label(rank))
  }
  $('board').replaceChildren(...nodes)
  if (focus) $('board').querySelector(`[data-at="${focus}"]`)?.focus({ preventScroll: true })
}
function drawHand(id, side) {
  const box = $(id), me = side === S.me, entries = Object.entries(S.pos.hand[side])
  box.hidden = prefs.mode === 'learn'
  box.replaceChildren(document.createTextNode(`${me ? 'Your' : "Opponent's"} hand${entries.length ? '' : ': empty'}`), ...entries.map(([p, n]) => {
    const b = document.createElement('button')
    b.type = 'button'; b.disabled = !me; b.ariaLabel = `${n} ${NAMES[p]} in hand`
    if (me) b.ariaPressed = String(S.selected === p + '*' || S.hint === p + '*')
    const piece = pieceNode(side === 'b' ? p : p.toLowerCase())
    piece.classList.remove('them')
    b.append(piece, `×${n}`)
    b.onclick = () => press(p + '*')
    return b
  }))
}
function setText(node, text) { if (node.textContent !== text) node.textContent = text }
function draw(focus) {
  const m = mode(), name = prefs.mode, drill = ['lines', 'traps', 'mates'].includes(name)
  for (const b of document.querySelectorAll('[data-mode]')) b.ariaPressed = String(b.dataset.mode === name)
  for (const box of document.querySelectorAll('[data-for]')) box.hidden = !box.dataset.for.split(' ').includes(name)
  drawBoard(focus)
  drawHand('hand-top', S.me === 'b' ? 'w' : 'b')
  drawHand('hand-bottom', S.me)
  setText($('title'), m.title())
  setText($('status'), m.status())
  $('advice').hidden = !S.note; setText($('advice'), S.note)
  // Before the end of a lesson: hint, answer, skip. After it: the next one, or this one again.
  $('next').hidden = !drill || !S.over
  $('hint').hidden = $('answer').hidden = $('skip').hidden = !drill || S.over
  $('hint').disabled = $('answer').disabled = S.busy
  $('undo').hidden = drill; $('undo').disabled = !m.canUndo?.()
  $('copy').hidden = name !== 'play'
  $('side').value = prefs.side; $('level').value = prefs.level; $('hints').checked = prefs.hints
  $('length').value = String(prefs.length); $('hide').checked = prefs.hide; $('auto').checked = prefs.auto
  if (m.items) {
    const kinds = { trap: 'Traps to set', gotcha: 'Gotchas to avoid' }
    const option = (l) => new Option(`${finished(`${m.pick}:${l.id}`) ? '✓ ' : ''}${l.title}`, l.id)
    const groups = Object.entries(kinds).map(([kind, label]) => { const g = document.createElement('optgroup'); g.label = label; g.append(...m.items.filter((l) => l.kind === kind).map(option)); return g })
    $('lesson').replaceChildren(...(m.items[0].kind ? groups : m.items.map(option)))
    $('lesson').value = m.lesson.id
  }
  const source = $('source')
  source.hidden = !(m.source || m.lesson?.url)
  if (m.lesson?.url) {
    const a = document.createElement('a')
    a.href = m.lesson.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = m.lesson.source
    source.replaceChildren('Line from ', a, '. Explanations are ours.')
  } else if (m.source) setText(source, m.source())
  const list = m.list()
  $('list-title').hidden = !list.length; setText($('list-title'), m.listTitle)
  $('steps').replaceChildren(...list.map((s, i) => {
    const li = document.createElement('li')
    li.className = `${s.next ? 'next' : s.done ? 'done' : ''}${s.them ? ' theirs' : ''}`
    if (s.next) li.ariaCurrent = 'step'
    const mark = document.createElement('span'), move = document.createElement('b'), why = document.createElement('span')
    mark.textContent = drill ? i + 1 : s.done ? '✓' : i + 1
    move.textContent = s.hidden ? '?' : pretty(s.move); why.textContent = s.hidden ? '' : s.why
    li.append(mark, move, why)
    return li
  }))
}

// --- controls

function nextLesson() {
  const m = mode()
  if (m.items) { prefs[m.pick] = m.items[(m.items.indexOf(m.lesson) + 1) % m.items.length].id; save() }
  m.begin()
}
for (const b of document.querySelectorAll('[data-mode]')) {
  b.onclick = () => {
    if (b.dataset.mode === prefs.mode) return
    prefs.mode = b.dataset.mode; save()
    enter()
  }
}
const enter = () => (prefs.mode === 'play' ? play.begin(prefs.moves) : mode().begin()) // back to the game in progress
$('next').onclick = $('skip').onclick = nextLesson
$('hint').onclick = hint
$('answer').onclick = () => mode().answer()
$('new').onclick = () => (prefs.mode === 'mates' ? mate.begin(true) : mode().begin())
$('undo').onclick = () => mode().undo()
$('lesson').onchange = (e) => { prefs[mode().pick] = e.target.value; save(); mode().begin() }
$('length').onchange = (e) => { prefs.length = Number(e.target.value); save(); mate.queue = []; mate.begin() }
$('hide').onchange = (e) => { prefs.hide = e.target.checked; save(); draw() }
$('auto').onchange = (e) => { prefs.auto = e.target.checked; save() }
$('side').onchange = (e) => { prefs.side = e.target.value; prefs.moves = []; save(); mode().begin() }
$('level').onchange = (e) => { prefs.level = e.target.value; save() }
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
if (!modes[prefs.mode]) prefs.mode = 'learn'
enter()
