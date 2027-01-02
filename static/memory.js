// Blindfold training: seeing a position at once (Flash), keeping it up to date from moves you hear (Follow the moves),
// and calculating on a board you cannot see (Blind mate).
const FULL = 40 // pieces in shogi, captured ones included; also the most moves to follow
const KINDS = ['K', 'R', 'B', 'G', 'S', 'N', 'L', 'P'], NO_PROMOTION = 'KG'
const other = (side) => (side === 'b' ? 'w' : 'b')
const empty = (side = 'b') => ({ board: {}, hand: { b: {}, w: {} }, side, sfen: '' })
const sum = (list) => list.reduce((a, b) => a + b, 0)

/** The same position with left and right changed. */
export function mirror(pos) {
  return { ...pos, board: Object.fromEntries(Object.entries(pos.board).map(([at, p]) => [`${10 - at[0]}${at[1]}`, p])) }
}
export function toSfen({ board, hand, side }) {
  const rows = [...'abcdefghi'].map((rank) => [9, 8, 7, 6, 5, 4, 3, 2, 1].map((file) => board[file + rank] || '.').join('').replace(/\.+/g, (gap) => gap.length))
  const held = ['b', 'w'].flatMap((s) => Object.entries(hand[s]).map(([p, n]) => (n > 1 ? n : '') + (s === 'b' ? p : p.toLowerCase()))).join('')
  return `${rows.join('/')} ${side} ${held || '-'} 1`
}
/**
 * All the pieces of a position in the order they are added, level by level: outward from the king under attack, so that
 * the pieces belong together, with the captured ones spread evenly between them.
 */
export function outward(pos, random = Math.random) {
  const king = Object.keys(pos.board).find((at) => pos.board[at] === (pos.side === 'b' ? 'k' : 'K'))
  const far = (at) => Math.max(Math.abs(at[0] - king[0]), Math.abs(at.charCodeAt(1) - king.charCodeAt(1)))
  const shuffled = (list) => list.map((x) => [random(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x)
  const board = shuffled(Object.keys(pos.board)).sort((a, b) => far(a) - far(b)).map((at) => ({ at, piece: pos.board[at] }))
  const held = shuffled(['b', 'w'].flatMap((side) => Object.entries(pos.hand[side]).flatMap(([p, n]) => Array.from({ length: n }, () => ({ side, piece: p })))))
  const spread = (list) => list.map((x, i) => [(i + 0.5) / list.length, x])
  return [...spread(board), ...spread(held)].sort((a, b) => a[0] - b[0]).map(([, x]) => x)
}
export function build(pieces, side) {
  const pos = empty(side)
  for (const { at, side: holder, piece } of pieces) { if (at) pos.board[at] = piece; else pos.hand[holder][piece] = (pos.hand[holder][piece] || 0) + 1 }
  return pos
}
/** How many pieces of `want` are right in `got`, which squares differ, and whether the captured pieces do. */
export function compare(want, got) {
  const squares = [...new Set([...Object.keys(want.board), ...Object.keys(got.board)])], wrong = squares.filter((at) => want.board[at] !== got.board[at])
  let right = squares.length - wrong.length, hands = true
  for (const side of ['b', 'w']) for (const p of KINDS) { const a = want.hand[side][p] || 0, b = got.hand[side][p] || 0; right += Math.min(a, b); if (a !== b) hands = false }
  return { right, wrong, hands, ok: !wrong.length && hands, total: Object.keys(want.board).length + sum(['b', 'w'].flatMap((s) => Object.values(want.hand[s]))) }
}

// --- saying a move

const JA = { digits: ['', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'], kanji: ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'], wide: ['', '１', '２', '３', '４', '５', '６', '７', '８', '９'] }
const JA_PIECE = { P: ['歩', 'ふ'], L: ['香', 'きょう'], N: ['桂', 'けい'], S: ['銀', 'ぎん'], G: ['金', 'きん'], B: ['角', 'かく'], R: ['飛', 'ひしゃ'], K: ['玉', 'ぎょく'], '+P': ['と', 'ときん'], '+L': ['成香', 'なりきょう'], '+N': ['成桂', 'なりけい'], '+S': ['成銀', 'なりぎん'], '+B': ['馬', 'うま'], '+R': ['龍', 'りゅう'] }
const EN_PIECE = { P: 'pawn', L: 'lance', N: 'knight', S: 'silver', G: 'gold', B: 'bishop', R: 'rook', K: 'king' }
/** A move in words. `pos` and `legal` are from before it; the square it comes from is named only when two pieces could make it. */
export function words(pos, legal, move, me, ja) {
  const drop = move[1] === '*', from = move.slice(0, 2), to = move.slice(2, 4), piece = drop ? move[0] : pos.board[from].toUpperCase()
  const rivals = legal.filter((m) => m.slice(2, 4) === to && m[1] !== '*' && m.slice(0, 2) !== from && pos.board[m.slice(0, 2)].toUpperCase() === piece)
  const plus = move[4] === '+', could = !plus && !drop && legal.includes(move + '+')
  const unclear = rivals.length > 0
  if (ja) {
    const rank = (at) => at.charCodeAt(1) - 96, [name, sound] = JA_PIECE[piece], black = pos.side === 'b'
    return {
      text: `${black ? '▲' : '△'}${JA.wide[to[0]]}${JA.kanji[rank(to)]}${name}${drop ? '打' : plus ? '成' : could ? '不成' : ''}${unclear && !drop ? `（${from[0]}${rank(from)}から）` : ''}`,
      sound: `${black ? 'せんて' : 'ごて'}、${JA.digits[to[0]]}、${JA.digits[rank(to)]}、${sound}${drop ? '、うつ' : plus ? '、なり' : could ? '、ふなり' : ''}${unclear && !drop ? `。${JA.digits[from[0]]}、${JA.digits[rank(from)]}、から` : ''}`,
    }
  }
  const who = pos.side === me ? 'You' : 'Opponent', name = `${piece[0] === '+' ? 'promoted ' : ''}${EN_PIECE[piece.at(-1)]}`, end = drop ? ', drop' : plus ? ', promotes' : could ? ', does not promote' : ''
  const say = (at) => `${at[0]} ${at[1].toUpperCase()}`
  return { text: `${who}: ${name} ${to}${unclear && !drop ? ` from ${from}` : ''}${end}`, sound: `${who}, ${name}, ${say(to)}${unclear && !drop ? `, from ${say(from)}` : ''}${end}` }
}
const speech = globalThis.speechSynthesis
const voice = (lang) => speech?.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang)).sort((a, b) => b.localService - a.localService)[0]
speech?.getVoices() // some browsers load the voices only when asked
export const quiet = () => speech?.cancel()
/** Reads it aloud and waits for the end. False when this device cannot. Some browsers never report the end, so there is a limit. */
function speak(sound, lang, wait) {
  const v = voice(lang)
  if (!v) return false
  return new Promise((done) => {
    const u = new SpeechSynthesisUtterance(sound)
    u.voice = v; u.lang = v.lang; u.rate = 0.95
    u.onend = () => done(true); u.onerror = () => done(false)
    speech.speak(u)
    wait(2500 + sound.length * 200).then(() => done(true))
  })
}

export function make({ S, prefs, save, ask, show, run, draw, parse, record, puzzles, mate, wait, choose, pretty, turnNow, newTurn }) {
  const memory = { seconds: 1, voice: 'ja', answer: 'board', look: 10, levels: {}, best: {}, ...prefs.memory }
  prefs.memory = memory
  const fresh = () => { const mark = newTurn(); return () => mark === turnNow() }
  const painted = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  const lang = () => (memory.voice === 'ja' ? 'ja' : 'en')
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
  /** Says a move: aloud when wanted and possible, and always in writing. */
  async function tell(w) {
    const spoken = memory.voice !== 'off' && await speak(w.sound, lang(), wait)
    await wait(spoken ? 450 : 1400)
  }
  const mute = () => (memory.voice !== 'off' && !voice(lang()) ? `This browser has no ${memory.voice === 'ja' ? 'Japanese' : 'English'} voice, so the moves are only written.` : '')
  const clear = (part) => Object.assign(S, { legal: [], check: false, last: '', selected: '', hint: '', note: '', busy: false, over: false, slide: false, blind: false, ...part })

  /** What Flash and Follow the moves share: the level, the pieces you place, and the check of them. */
  const rebuild = {
    state: 'ready', brush: 'P', mine: true, promoted: false, got: empty(), want: empty(), result: null, mineShown: false,
    get level() { return Math.min(FULL, Math.max(1, memory.levels[this.key()] || 1)) },
    setLevel(n) { memory.levels[this.key()] = n; save() },
    title() { const best = memory.best[this.key()]; return `Level ${this.level} of ${FULL}${best ? ` · best ${best}` : ''}` },
    editing() { return this.state === 'build' || this.state === 'quiz' },
    piece() { const p = (this.promoted && !NO_PROMOTION.includes(this.brush) ? '+' : '') + this.brush; return (S.me === 'b') === this.mine ? p : p.toLowerCase() },
    placed() { return Object.keys(this.got.board).length + sum(['b', 'w'].flatMap((s) => Object.values(this.got.hand[s]))) },
    startBuild() { this.state = 'build'; this.got = empty(S.me); clear({ pos: this.got }); draw() },
    press(at) {
      if (this.state !== 'build') return
      if (at[1] === '*') return
      const piece = this.piece()
      if (this.got.board[at] === piece) delete this.got.board[at]; else this.got.board[at] = piece
      draw(at)
    },
    /** A captured piece: one more of the chosen kind, or one less of a kind that is there. */
    hold(side, kind) {
      if (this.state !== 'build') return
      const hand = this.got.hand[side]
      if (kind) { if (!--hand[kind]) delete hand[kind] } else if (this.brush !== 'K') hand[this.brush] = (hand[this.brush] || 0) + 1
      draw()
    },
    choose(kind, mine) { this.brush = kind; this.mine = mine; if (this.state === 'quiz') return this.reply(this.piece()); draw() },
    flip() { this.promoted = !this.promoted; draw() },
    /** One level up when everything is right, one down when not. The same position again leaves the level alone. */
    settle(ok, text) {
      const level = this.level, key = this.key()
      this.state = 'done'; S.over = true
      let step = 'The level stays.'
      if (!this.again) {
        if (ok) memory.best[key] = Math.max(memory.best[key] || 0, level)
        const next = Math.min(FULL, Math.max(1, level + (ok ? 1 : -1)))
        this.setLevel(next)
        step = next === level ? `You stay on level ${level}.` : `${ok ? 'Up' : 'Down'} to level ${next}.`
      }
      this.result = { ...this.result, ok, text: `${text} ${step}` }
      record.add('end', { result: text })
    },
    check() {
      const r = compare(this.want, this.got), extra = this.placed() > r.total ? ` (you placed ${this.placed()})` : ''
      this.result = r; this.mineShown = false
      record.add('answer', { answer: toSfen(this.got) })
      this.settle(r.ok, r.ok ? 'All right.' : `${r.right} of ${plural(r.total, 'piece')} right${extra}.`)
      this.display()
    },
    display() { Object.assign(S, { pos: this.mineShown ? this.got : this.want, blind: false }); draw() },
    wrong(at) { return this.state === 'done' && this.result?.wrong?.includes(at) },
    wrongHand(side) { const sum_ = (h) => KINDS.map((k) => h[side][k] || 0).join(); return this.state === 'done' && Boolean(this.result?.wrong) && sum_(this.want.hand) !== sum_(this.got.hand) },
    good() { return this.state === 'done' && this.result.ok },
    list: () => [], listTitle: '',
    after() {
      const swap = this.result.wrong && !this.result.ok
      return [
        { text: 'Next', primary: true, go: () => this.start(false) },
        swap && { text: this.mineShown ? 'Show the position' : 'Show my answer', go: () => { this.mineShown = !this.mineShown; this.display() } },
        { text: 'Same again', go: () => this.start(true) },
      ].filter(Boolean)
    },
  }
  const extend = (base, part) => Object.defineProperties(Object.create(base), Object.getOwnPropertyDescriptors(part))

  const flash = extend(rebuild, {
    key: () => `flash${memory.seconds}`,
    begin() {
      newTurn(); record.session = ''
      this.state = 'ready'; this.result = null
      clear({ me: 'b', pos: empty(), over: true })
      draw()
    },
    async start(again) {
      const on = fresh()
      this.again = again && Boolean(this.pieces)
      if (!this.again) {
        let pos = parse(puzzles[Math.floor(Math.random() * puzzles.length)].sfen)
        if (Math.random() < 0.5) pos = mirror(pos)
        this.side = pos.side; this.pieces = outward(pos).slice(0, this.level)
      }
      this.want = build(this.pieces, this.side); this.result = null
      this.state = 'get-ready'
      clear({ me: this.side, pos: empty(this.side) }); draw()
      await wait(900)
      if (!on()) return
      this.state = 'look'; S.pos = this.want; draw()
      await painted() // the time starts when the pieces are on the screen
      await wait(memory.seconds * 1000)
      if (!on()) return
      record.begin('flash', { pieces: this.pieces.length, seconds: memory.seconds, sfen: toSfen(this.want), again: this.again })
      this.startBuild()
    },
    status() {
      const n = this.state === 'ready' ? this.level : this.pieces.length
      if (this.state === 'ready') return `You see ${plural(n, 'piece')} for ${plural(memory.seconds, 'second')}, then put ${n === 1 ? 'it' : 'them'} back.`
      if (this.state === 'get-ready') return 'Look at the board…'
      if (this.state === 'look') return 'Look!'
      if (this.state === 'build') return `Put back what you saw: ${this.placed()} of ${n} placed.`
      return this.result.text
    },
    buttons() {
      if (this.state === 'ready') return [{ text: 'Show the position', primary: true, go: () => this.start(false) }]
      if (this.state === 'build') return [{ text: 'Check', primary: true, go: () => this.check(), off: !this.placed() }]
      return this.state === 'done' ? this.after() : []
    },
  })

  let games
  const follow = extend(rebuild, {
    key: () => 'follow',
    async begin() { newTurn(); this.state = 'ready'; return this.start(false) },
    /** A piece of a real game. Everything is fetched before you start, so that nothing waits between two moves. */
    start(again) {
      this.again = again && Boolean(this.moves); this.result = null; this.state = 'loading'; this.now = ''; this.heard = 0
      quiet(); record.session = ''
      clear({})
      return run(async (on) => {
        games ||= await (await fetch(new URL('games.json', import.meta.url))).json()
        if (!this.again) {
          const g = games[Math.floor(Math.random() * games.length)], all = g.moves.split(' '), n = this.level
          const at = Math.floor(Math.random() * (Math.min(70, all.length - n) + 1))
          Object.assign(this, { side: g.side, base: all.slice(0, at), moves: all.slice(at, at + n) })
          this.plies = null
        }
        S.me = this.side === 'sente' ? 'b' : 'w'
        const plies = this.plies || []
        for (let i = plies.length; i <= this.moves.length; i++) {
          const p = await ask('api/position', { moves: [...this.base, ...this.moves.slice(0, i)] })
          if (!on()) return
          plies.push(p)
          if (i === 0) { show(p); draw() }
        }
        this.plies = plies
        show(plies[0])
        this.want = parse(plies.at(-1).sfen); this.state = 'study'
      })
    },
    async listen(first = true) {
      const on = fresh()
      quiet()
      if (first) record.begin('follow', { side: this.side, base: this.base, count: this.moves.length, again: this.again })
      const back = this.state
      this.state = 'listen'; this.now = ''; this.heard = 0
      const note = mute()
      if (first) clear({ pos: empty(S.me), blind: true })
      S.note = note
      draw()
      for (const [i, move] of this.moves.entries()) {
        const p = this.plies[i], w = words(parse(p.sfen), p.legal, move, S.me, memory.voice === 'ja')
        this.now = w.text; this.heard = i + 1; draw()
        await tell(w)
        if (!on()) return
      }
      if (!first) { this.state = back; S.note = ''; return draw() }
      if (memory.answer === 'board') return this.startBuild()
      this.quiz()
    },
    /** Three squares to name: two that the moves touched, and any other one. */
    quiz() {
      const touched = [...new Set(this.moves.flatMap((m) => (m[1] === '*' ? [m.slice(2, 4)] : [m.slice(2, 4), m.slice(0, 2)])))], any = Object.keys(this.want.board).filter((at) => !touched.includes(at))
      const pick = (list) => list.splice(Math.floor(Math.random() * list.length), 1)[0]
      this.asked = [pick(touched), pick(touched), pick(any)].filter(Boolean); this.answers = []
      this.state = 'quiz'; this.got = empty(S.me); this.promoted = false
      clear({ pos: this.got }); S.hint = this.asked[0]
      draw()
    },
    reply(piece) {
      if (this.state !== 'quiz') return
      const at = this.asked[this.answers.length]
      this.answers.push(piece)
      if (piece) this.got.board[at] = piece
      this.promoted = false
      S.hint = this.asked[this.answers.length] || ''
      if (this.answers.length < this.asked.length) return draw()
      const wrong = this.asked.filter((sq, i) => (this.want.board[sq] || '') !== this.answers[i]), right = this.asked.length - wrong.length
      this.result = { wrong, hands: true }; this.mineShown = false
      this.got.hand = structuredClone(this.want.hand) // not asked
      record.add('answer', { squares: this.asked, answers: this.answers })
      this.settle(!wrong.length, wrong.length ? `${right} of ${this.asked.length} squares right.` : 'All right.')
      this.display()
    },
    settle(ok, text) {
      for (const move of this.moves) record.add('reply', { move })
      rebuild.settle.call(this, ok, text)
      S.hint = ''
    },
    list() { return this.state === 'done' ? this.moves.map((move, i) => ({ move, why: '', done: true, them: ((this.base.length + i) % 2 === 0) !== (S.me === 'b') })) : [] },
    listTitle: 'The moves',
    status() {
      const n = this.moves?.length || this.level
      if (this.state === 'loading' || this.state === 'ready') return S.busy || !S.note ? 'Setting up a position…' : 'The position did not load.'
      if (this.state === 'study') return `Learn this position, as long as you like. Then it disappears and you hear ${plural(n, 'move')}.`
      if (this.state === 'listen') return this.now ? `${this.heard} of ${n}: ${this.now}` : 'Listen…'
      if (this.state === 'build') return `Build the position after ${n === 1 ? 'that move' : `those ${n} moves`}: ${this.placed()} of ${FULL} placed.`
      if (this.state === 'quiz') return `What is on ${this.asked[this.answers.length]} now? (${this.answers.length + 1} of ${this.asked.length})`
      return this.result.text
    },
    buttons() {
      const again = { text: 'Hear the moves again', go: () => this.listen(false) }
      if (this.state === 'loading' && !S.busy) return [{ text: 'Try again', primary: true, go: () => this.start(false) }]
      if (this.state === 'study') return [{ text: 'Hide it and listen', primary: true, go: () => this.listen() }, { text: 'Another position', go: () => this.start(false) }]
      if (this.state === 'build') return [{ text: 'Check', primary: true, go: () => this.check(), off: !this.placed() }, again]
      if (this.state === 'quiz') return [{ text: 'Empty square', go: () => this.reply('') }, again]
      return this.state === 'done' ? this.after() : []
    },
  })

  /** A checkmate puzzle on a board you cannot see. The rules and proofs are those of Checkmates. */
  const blind = extend(mate, {
    key: 'blind', queue: [], state: 'look', told: '',
    async begin(again = false) {
      quiet()
      this.state = 'look'; this.told = ''
      clear({ pos: empty() }) // not the last puzzle while this one loads
      const work = mate.begin.call(this, again), on = ((mark) => () => mark === turnNow())(turnNow())
      await work
      if (!on() || S.note) return
      if (!memory.look) return
      await painted(); await wait(memory.look * 1000)
      if (on() && this.state === 'look') this.hide()
    },
    hide() { this.state = 'blind'; S.blind = true; S.selected = ''; S.note = mute(); draw() },
    async peek() {
      const mark = turnNow()
      this.helped = true; record.add('hint', {})
      S.blind = false; S.selected = ''; this.state = 'peek'; draw()
      await wait(2000)
      if (mark === turnNow() && this.state === 'peek') { this.state = 'blind'; S.blind = true; draw() }
    },
    async press(target) {
      if (this.state !== 'blind' || S.busy || S.over) return
      if (!S.selected || target[1] === '*' || S.selected === target) { S.selected = S.selected === target ? '' : target; S.note = ''; return draw(target) }
      const move = S.selected + target, plain = S.legal.includes(move), plus = S.legal.includes(move + '+')
      S.selected = ''
      if (!plain && !plus) { S.note = `${move[1] === '*' ? pretty(move) : `${move.slice(0, 2)}–${target}`} is not a legal move here.`; record.add('move', { move, ok: false }); return draw(target) }
      let end = plus ? '+' : ''
      if (plain && plus) { const mark = turnNow(); end = await choose('promote'); if (end === null || mark !== turnNow()) return draw(target) }
      return this.move(move + end)
    },
    async move(move) {
      const before = this.moves.length
      const work = mate.move.call(this, move), mark = turnNow()
      await work
      if (mark !== turnNow() || S.over || this.moves.length === before) return
      // The defence, in words. It was legal in the position after your move, which the engine shows again here.
      const reply = this.moves.at(-1), p = await ask('api/mate/view', this.ask(this.moves.slice(0, -1))).catch(() => null)
      if (!p || mark !== turnNow()) return
      const w = words(parse(p.sfen), p.legal, reply, S.me, memory.voice === 'ja')
      this.told = w.text; draw()
      if (memory.voice !== 'off') await speak(w.sound, lang(), wait)
    },
    solved(on) { this.state = 'done'; S.blind = false; quiet(); return mate.solved.call(this, on) },
    answer() { this.state = 'done'; S.blind = false; quiet(); return mate.answer.call(this) },
    good() { return S.over && this.result !== 'shown' },
    list() { return S.over ? mate.list.call(this) : [] },
    status() {
      if (S.over || this.state === 'done') return this.result ? mate.status.call(this) : 'This is the mate.'
      if (this.state === 'look') return `${this.length()}. Learn the position${memory.look ? `: it disappears after ${memory.look} seconds` : ', then hide it'}.`
      if (this.told) return `${this.told}. Your move.`
      return `${this.length()}. Press the square a piece is on, then where it goes.`
    },
    buttons() {
      if (S.over) return [{ text: 'Next', primary: true, go: () => this.begin() }, { text: 'Same again', go: () => this.begin(true) }]
      if (this.state === 'look') return [{ text: 'Hide the pieces', primary: true, go: () => this.hide(), off: S.busy || !S.pos.sfen }]
      if (this.state === 'done') return []
      return [{ text: 'Peek', go: () => this.peek(), off: S.busy || this.state === 'peek' }, { text: 'Answer', go: () => this.answer(), off: S.busy }, { text: 'Skip', go: () => this.begin() }]
    },
  })
  return { flash, follow, blind }
}
