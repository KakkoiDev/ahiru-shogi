// The server's engine is the rulebook for games: this page draws positions and sends moves. In "Learn the order"
// only your own moves are played, so that board is kept here.
const $ = (id) => document.getElementById(id)
const KANJI = { P: '歩', L: '香', N: '桂', S: '銀', G: '金', B: '角', R: '飛', K: '玉', '+P': 'と', '+L': '杏', '+N': '圭', '+S': '全', '+B': '馬', '+R': '龍' }
const NAMES = { P: 'pawn', L: 'lance', N: 'knight', S: 'silver', G: 'gold', B: 'bishop', R: 'rook', K: 'king' }
const START = 'lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1'
const KEY = 'ahiru-trainer'
const steps = await (await fetch('steps.json')).json()

const prefs = { mode: 'learn', side: 'sente', level: 'gentle', hints: true, moves: [] }
try { Object.assign(prefs, JSON.parse(localStorage.getItem(KEY)) || {}) } catch { /* a fresh start */ }

let pos = parse(START) // what the board shows
let legal = [], check = false, last = '', over = ''
let keys = [] // one "position, check" per ply, to see repetition
let selected = '', busy = false, learned = 0, note = ''
let turn = 0 // goes up with every new position, so late answers are dropped

const learning = () => prefs.mode === 'learn'
const mine = () => (prefs.side === 'sente' ? 'b' : 'w')
const pretty = (m) => (m[1] === '*' ? `${NAMES[m[0]]} to ${m.slice(2)}` : `${m.slice(0, 2)}–${m.slice(2, 4)}${m[4] ? ' promoting' : ''}`)
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)) } catch { /* private window */ } }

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
const owner = (piece) => (piece && piece.replace('+', '') === piece.replace('+', '').toUpperCase() ? 'b' : 'w')

async function ask(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error((await r.text()).trim() || `HTTP ${r.status}`)
  return r.json()
}

// The next of the ten moves: in a game, the first one not yet played that is legal now.
function nextStep() {
  const list = steps[prefs.side]
  if (learning()) return list[learned]
  if (over || pos.side !== mine()) return undefined
  return list.find((s) => !played(s.move) && legal.includes(s.move))
}
const played = (move) => prefs.moves.some((m, i) => m === move && (i % 2 === 0) === (mine() === 'b'))

// --- learning the order

function resetLearn(count = 0) {
  turn++
  pos = parse(START); learned = 0; last = ''; selected = ''; check = false; over = ''; note = ''
  for (let i = 0; i < count; i++) applyStep()
  draw()
}
function applyStep() {
  const { move } = steps[prefs.side][learned++]
  pos.board[move.slice(2, 4)] = pos.board[move.slice(0, 2)]
  delete pos.board[move.slice(0, 2)]
  last = move
}

// --- a game

async function load(moves) {
  const mark = ++turn
  busy = true; selected = ''; note = ''
  draw()
  try {
    // Rebuild the repetition record when it does not match the game (after a reload).
    if (keys.length > moves.length + 1) keys.length = moves.length + 1
    for (let n = Math.min(keys.length, moves.length); n <= moves.length; n++) {
      const p = await ask('api/position', { moves: moves.slice(0, n) })
      if (mark !== turn) return
      keys[n] = { at: p.sfen.replace(/ \d+$/, ''), check: p.check }
      if (n === moves.length) { pos = parse(p.sfen); legal = p.legal; check = p.check }
    }
    prefs.moves = moves; last = moves.at(-1) || ''; save()
    over = result()
    busy = false
    draw()
    if (over) return
    if (pos.side === mine()) return advise(mark)
    busy = true; draw()
    const { move } = await ask('api/reply', { moves, level: prefs.level })
    if (mark !== turn) return
    if (move === 'resign' || move === 'win') { busy = false; over = move === 'resign' ? 'Your opponent resigns. You win!' : 'Your opponent wins.'; return draw() }
    await load([...moves, move])
  } catch (error) {
    if (mark !== turn) return
    busy = false
    note = `The engine did not answer (${error.message}). Press Take back or Start again.`
    draw()
  }
}

function result() {
  if (!legal.length) return pos.side === mine() ? `${check ? 'Checkmate' : 'No legal moves'}. Your opponent wins.` : `${check ? 'Checkmate' : 'No legal moves'}. You win!`
  const now = keys.at(-1).at
  const same = keys.flatMap((k, i) => (k.at === now ? [i] : []))
  if (same.length < 4) return ''
  // Fourth time: a draw, unless one side gave check on every move in between; that side loses.
  const cycle = keys.slice(same[0] + 1)
  const first = same[0] + 1
  const always = (parity) => cycle.every((k, i) => (first + i) % 2 !== parity || k.check)
  const meParity = mine() === 'b' ? 1 : 0
  if (always(meParity)) return 'Perpetual check by you. Your opponent wins.'
  if (always(1 - meParity)) return 'Perpetual check by your opponent. You win!'
  return 'The same position four times: a draw (sennichite).'
}

// Is the next Duck move safe here, or is there something to answer first?
async function advise(mark) {
  const step = nextStep()
  if (!step || !prefs.hints) return
  try {
    const a = await ask('api/advice', { moves: prefs.moves, move: step.move })
    if (mark !== turn || a.loss < LOSS) return
    note = `Look first: ${pretty(step.move)} seems risky here. The engine prefers ${pretty(a.best)}.`
    draw()
  } catch { /* advice is extra; the game goes on without it */ }
}
// Centipawns. In test games ordinary Duck moves cost up to 284; ignoring a bishop attack on the rook cost 747.
const LOSS = 400

// --- moving

async function press(target) { // a square such as 5h, or a hand piece such as P*
  if (busy || over || (learning() && learned >= 10)) return
  const own = target[1] === '*' || (pos.board[target] && owner(pos.board[target]) === mine())
  if (!selected || own) {
    selected = own && selected !== target ? target : ''
    return draw(target)
  }
  const move = selected + target
  if (learning()) {
    const want = steps[prefs.side][learned].move
    selected = ''
    if (move === want) { note = ''; applyStep() } else note = prefs.hints ? `Not yet. Next is ${pretty(want)}.` : 'That is not the next move. Try again, or show the next move.'
    return draw(target)
  }
  const plain = legal.includes(move), promoted = legal.includes(move + '+')
  selected = ''
  if (!plain && !promoted) { note = check ? 'You are in check: that move does not answer it.' : 'That move is not legal.'; return draw(target) }
  let plus = promoted ? '+' : ''
  if (plain && promoted) {
    const mark = turn
    plus = await choosePromotion()
    if (plus === null || mark !== turn) return draw(target)
  }
  await load([...prefs.moves, move + plus])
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

// --- drawing

function pieceNode(piece) {
  const node = document.createElement('span')
  const kind = piece.toUpperCase()
  node.className = `piece${piece[0] === '+' ? ' prom' : ''}${owner(piece) === mine() ? '' : ' them'}`
  node.lang = 'ja'
  node.textContent = KANJI[kind]
  node.ariaHidden = 'true'
  return node
}
function drawBoard(focus) {
  const files = [9, 8, 7, 6, 5, 4, 3, 2, 1], ranks = [...'abcdefghi']
  if (mine() === 'w') { files.reverse(); ranks.reverse() }
  const step = prefs.hints && !busy && !selected ? nextStep() : undefined
  const targets = new Set(learning() || !selected ? [] : legal.filter((m) => m.startsWith(selected)).map((m) => m.slice(2, 4)))
  const label = (t) => { const s = document.createElement('span'); s.className = 'label'; s.textContent = t; s.ariaHidden = 'true'; return s }
  const nodes = [...files.map(label), label('')]
  for (const rank of ranks) {
    for (const file of files) {
      const at = file + rank, piece = pos.board[at], b = document.createElement('button')
      b.type = 'button'; b.className = 'sq'; b.dataset.at = at
      const whose = piece && (owner(piece) === mine() ? 'your' : "opponent's")
      b.ariaLabel = piece ? `${at}, ${whose} ${piece[0] === '+' ? 'promoted ' : ''}${NAMES[piece.at(-1).toUpperCase()]}` : `${at}, empty`
      if (piece) b.append(pieceNode(piece))
      const mark = (name, on) => on && b.classList.add(name)
      mark('last', last && (last.slice(2, 4) === at || last.slice(0, 2) === at))
      mark('from', step?.move.slice(0, 2) === at); mark('to', step?.move.slice(2, 4) === at)
      mark('sel', selected === at); mark('can', targets.has(at))
      mark('check', check && piece?.toUpperCase() === 'K' && owner(piece) === pos.side)
      b.onclick = () => press(at)
      nodes.push(b)
    }
    nodes.push(label(rank))
  }
  $('board').replaceChildren(...nodes)
  if (focus) $('board').querySelector(`[data-at="${focus}"]`)?.focus({ preventScroll: true })
}
function drawHand(id, side) {
  const box = $(id), me = side === mine()
  const entries = Object.entries(pos.hand[side])
  box.hidden = learning()
  box.replaceChildren(document.createTextNode(`${me ? 'Your' : "Opponent's"} hand${entries.length ? '' : ': empty'}`), ...entries.map(([p, n]) => {
    const b = document.createElement('button')
    b.type = 'button'; b.disabled = !me; b.ariaLabel = `${n} ${NAMES[p]} in hand`
    if (me) b.ariaPressed = String(selected === p + '*')
    const piece = pieceNode(side === 'b' ? p : p.toLowerCase())
    piece.classList.remove('them')
    b.append(piece, `×${n}`)
    b.onclick = () => press(p + '*')
    return b
  }))
}
function status() {
  if (learning()) {
    if (learned >= 10) return 'The Duck is set. Hide the next move and try it from memory, or play a game.'
    return prefs.hints ? `Move ${learned + 1} of 10: ${pretty(steps[prefs.side][learned].move)}. ${steps[prefs.side][learned].why}.` : `Move ${learned + 1} of 10. What comes next?`
  }
  if (over) return over
  if (busy) return prefs.moves.length % 2 === (mine() === 'b' ? 1 : 0) ? 'Your opponent is thinking…' : 'One moment…'
  const step = nextStep(), danger = check ? 'You are in check. ' : ''
  if (step) return danger + (prefs.hints ? `Your move. Next in the order: ${pretty(step.move)}.` : 'Your move.')
  const left = steps[prefs.side].some((s) => !played(s.move))
  return danger + (left ? 'Your move. The rest of the order is not possible right now.' : 'Your move. The Duck is set: look for a rook swing or a weak file.')
}
function draw(focus) {
  for (const b of document.querySelectorAll('[data-mode]')) b.ariaPressed = String(b.dataset.mode === prefs.mode)
  drawBoard(focus)
  drawHand('hand-top', mine() === 'b' ? 'w' : 'b')
  drawHand('hand-bottom', mine())
  $('status').textContent = status()
  $('advice').hidden = !note; $('advice').textContent = note
  $('side').value = prefs.side; $('level').value = prefs.level; $('hints').checked = prefs.hints
  $('level-box').hidden = learning()
  $('copy').hidden = learning()
  $('undo').disabled = learning() ? !learned : prefs.moves.length < (mine() === 'b' ? 1 : 2)
  const next = nextStep()
  $('steps').replaceChildren(...steps[prefs.side].map((s, i) => {
    const li = document.createElement('li'), done = learning() ? i < learned : played(s.move)
    const hide = !prefs.hints && !done
    li.className = done ? 'done' : s === next && prefs.hints ? 'next' : ''
    if (s === next) li.ariaCurrent = 'step'
    const mark = document.createElement('span'), move = document.createElement('b'), why = document.createElement('span')
    mark.textContent = done ? '✓' : i + 1
    move.textContent = hide ? '?' : pretty(s.move); why.textContent = hide ? '' : s.why
    li.append(mark, move, why)
    return li
  }))
}

// --- controls

function begin() {
  keys = []; over = ''; save()
  if (learning()) resetLearn()
  else load([])
}
for (const b of document.querySelectorAll('[data-mode]')) {
  b.onclick = () => {
    if (b.dataset.mode === prefs.mode) return
    prefs.mode = b.dataset.mode; save()
    if (learning()) resetLearn()
    else { keys = []; load(prefs.moves) } // back to the game in progress
  }
}
$('side').onchange = (e) => { prefs.side = e.target.value; prefs.moves = []; begin() }
$('level').onchange = (e) => { prefs.level = e.target.value; save() }
$('hints').onchange = (e) => { prefs.hints = e.target.checked; note = ''; save(); draw(); if (!learning() && !busy && !over) advise(turn) }
$('new').onclick = begin
$('undo').onclick = () => {
  if (learning()) return resetLearn(learned - 1)
  // Back to your own previous turn.
  const n = prefs.moves.length, myTurn = (n % 2 === 0) === (mine() === 'b')
  load(prefs.moves.slice(0, Math.max(0, n - (myTurn ? 2 : 1))))
}
$('copy').onclick = async (e) => {
  const text = `position startpos${prefs.moves.length ? ' moves ' + prefs.moves.join(' ') : ''}`
  const button = e.currentTarget
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied' } catch { button.textContent = 'Could not copy' }
  setTimeout(() => { button.textContent = 'Copy position' }, 1500)
}

if (learning()) resetLearn()
else load(prefs.moves)
