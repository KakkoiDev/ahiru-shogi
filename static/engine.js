// The server's work done in the browser, for the public page: the same calls with the same answers (engine.go, mate.go
// and puzzles.go), from Fairy-Stockfish built for the web. History stays in this browser.
const LEVELS = { gentle: [-12, 50], easy: [-4, 100], club: [6, 300], strong: [20, 1000] }
const MOVE = /^([1-9][a-i][1-9][a-i]\+?|[PLNSGBR]\*[1-9][a-i])$/
const PROOF = 20000 // ms; a phone is slower than the Mac
const ILLEGAL = 'that move is not legal here'
const bare = (sfen) => sfen.slice(0, sfen.lastIndexOf(' '))

/** The engine needs a page with special headers. The service worker adds them, from the second load on. */
export async function prepare() {
  if (crossOriginIsolated) { sessionStorage.removeItem('ahiru-loaded'); return true }
  if (!navigator.serviceWorker || sessionStorage.getItem('ahiru-loaded')) return false
  await navigator.serviceWorker.register('sw.js')
  await navigator.serviceWorker.ready
  if (!navigator.serviceWorker.controller) await new Promise((done) => { navigator.serviceWorker.addEventListener('controllerchange', done, { once: true }); setTimeout(done, 3000) })
  sessionStorage.setItem('ahiru-loaded', '1')
  location.reload()
  return new Promise(() => {}) // the new page goes on
}

// --- talking to the engine, one request at a time

let engine, waiting, queue = Promise.resolve()
function send(commands, until, n = 1, limit = 30000) {
  return new Promise((done, fail) => {
    const timer = setTimeout(() => { waiting = null; fail(new Error('the engine did not answer')) }, limit)
    waiting = { lines: [], until, n, done: (lines) => { clearTimeout(timer); done(lines) } }
    for (const c of commands.split('\n')) engine.postMessage(c)
  })
}
function hear(text) {
  for (const line of text.split('\n')) {
    if (!waiting) return
    waiting.lines.push(line)
    if (line.startsWith(waiting.until) && --waiting.n === 0) { const w = waiting; waiting = null; w.done(w.lines) }
  }
}
let starting
const start = () => (starting ||= (async () => {
  if (!crossOriginIsolated) throw new Error('this browser does not let the engine run')
  await new Promise((done, fail) => {
    const s = document.createElement('script')
    s.src = new URL('engine/stockfish.js', import.meta.url).href
    s.onload = done; s.onerror = () => fail(new Error('the engine did not load'))
    document.head.append(s)
  })
  engine = await globalThis.Stockfish()
  engine.addMessageListener(hear)
  await send('usi', 'usiok')
  await send('setoption name UCI_Variant value shogi\nsetoption name Hash value 16\nisready', 'readyok')
})().catch((error) => { starting = null; throw error }))

function read(lines) {
  const p = { sfen: '', legal: [], check: false }
  for (const l of lines) {
    if (l.startsWith('Sfen: ')) p.sfen = l.slice(6).trim()
    else if (l.startsWith('Checkers:')) p.check = l.slice(9).trim() !== ''
    else { const m = /^(\S+): \d+$/.exec(l); if (m && MOVE.test(m[1])) p.legal.push(m[1]) }
  }
  return p
}
/** Runs f with the engine set to the position after moves, which are all checked to be legal. */
function at(from, moves, f) {
  const work = async () => {
    await start()
    if (moves.length > 600) throw new Error('this game is too long')
    if (!moves.every((m) => MOVE.test(m))) throw new Error(ILLEGAL)
    const set = `position ${from ? `sfen ${from}` : 'startpos'}${moves.length ? ` moves ${moves.join(' ')}` : ''}`
    const p = read([...await send(`${set}\nd`, 'Checkers:'), ...await send('go perft 1', 'Nodes searched')])
    // The engine silently stops at the first illegal move; the move number shows where it got to.
    if (!p.sfen.endsWith(` ${moves.length + 1}`)) throw new Error(ILLEGAL)
    return f(p)
  }
  const out = queue.then(work)
  queue = out.catch(() => {})
  return out
}
async function search(skill, ms, only) {
  const lines = await send(`setoption name Skill_Level value ${skill}\ngo movetime ${ms}${only ? ` searchmoves ${only}` : ''}`, 'bestmove')
  const out = { move: lines.at(-1).split(/\s+/)[1], reply: '', score: 0 }
  for (const l of lines) {
    const f = l.trim().split(/\s+/), pv = f.indexOf('pv'), s = f.indexOf('score')
    if (pv > 0) out.reply = f[pv + 2] || ''
    if (s < 0) continue
    const n = Number(f[s + 2])
    out.score = f[s + 1] !== 'mate' ? n : f[s + 2].startsWith('-') || n === 0 ? -100000 - n : 100000 - n
  }
  return out
}

// --- mates: every move of the solver checks, and the proof holds against every defence

function prover() {
  const until = Date.now() + PROOF, memo = new Map()
  async function children(p, moves, checksOnly) {
    if (Date.now() > until) throw new Error('the proof took too long')
    const from = `position sfen ${bare(p.sfen)} 1 moves `
    const batch = async (list, command, end) => {
      if (!list.length) return []
      const lines = await send(list.map((m) => `${from}${m}\n${command}`).join('\n'), end, list.length), out = [[]]
      for (const l of lines) { out.at(-1).push(l); if (l.startsWith(end)) out.push([]) }
      return out.slice(0, -1).map(read)
    }
    const kids = await batch(moves, 'd', 'Checkers:')
    const want = kids.map((_, i) => i).filter((i) => !checksOnly || kids[i].check)
    const lists = await batch(want.map((i) => moves[i]), 'go perft 1', 'Nodes searched')
    want.forEach((i, k) => { kids[i].legal = lists[k].legal })
    return kids
  }
  async function attacks(p, n, all) {
    const key = bare(p.sfen), b = memo.get(key) || { enough: Infinity, short: 0 }
    if (n <= b.short) return []
    if (!all && n >= b.enough) return ['']
    const kids = await children(p, p.legal, true), won = []
    for (const [i, c] of kids.entries()) {
      if (c.check && await falls(c, n - 1)) { won.push(p.legal[i]); if (!all) break }
    }
    if (won.length) b.enough = Math.min(b.enough, n); else b.short = Math.max(b.short, n)
    memo.set(key, b)
    return won
  }
  async function falls(p, n) {
    if (!p.legal.length) return p.check
    if (n <= 0) return false
    for (const c of await children(p, p.legal, false)) if (!(await attacks(c, n, false)).length) return false
    return true
  }
  /** The defence that lasts longest. */
  async function reply(p, n) {
    const kids = await children(p, p.legal, false)
    for (const [i, c] of kids.entries()) if (!(await attacks(c, n - 1, false)).length) return [p.legal[i], c]
    return [p.legal[0], kids[0]]
  }
  async function line(p, first, n) {
    for (const out = []; ;) {
      [p] = await children(p, [first], false)
      out.push(first); n--
      if (!p.legal.length) return out
      const [move, next] = await reply(p, n), won = await attacks(next, n, true)
      if (!won.length) throw new Error('the line does not mate')
      out.push(move); p = next; first = won[0]
    }
  }
  return { attacks, falls, reply, line }
}

// --- puzzles

let list
const puzzle = async (q) => {
  list ||= (await fetch(new URL('puzzles.json', import.meta.url))).json()
  const p = (await list).find((x) => x.id === q.puzzle)
  if (!p) throw new Error('there is no such puzzle')
  return q.mirror ? { ...p, sfen: flip(p.sfen), line: p.line.map(flipMove) } : p
}
const flip = (sfen) => { const [rows, ...rest] = sfen.split(' '); return [rows.split('/').map((r) => r.match(/\+?./g).reverse().join('')).join('/'), ...rest].join(' ') }
const flipMove = (m) => (m[1] === '*' ? m.slice(0, 2) + (10 - m[2]) + m.slice(3) : `${10 - m[0]}${m[1]}${10 - m[2]}${m.slice(3)}`)

// --- history, in this browser

const db = () => new Promise((done, fail) => {
  const r = indexedDB.open('ahiru', 1)
  r.onupgradeneeded = () => r.result.createObjectStore('events', { keyPath: 'id' })
  r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error)
})
async function events(mode, f) {
  const d = await db()
  try {
    return await new Promise((done, fail) => { const t = d.transaction('events', mode), r = f(t.objectStore('events')); t.oncomplete = () => done(r?.result); t.onerror = t.onabort = () => fail(t.error) })
  } finally { d.close() }
}

const bareEvent = ({ kept, ...e }) => e // without the note of which server has it

// --- the calls

const calls = {
  'api/position': (q) => at('', q.moves, (p) => p),
  'api/reply': (q) => at('', q.moves, async (p) => {
    if (!p.legal.length) throw new Error('the game is over')
    return { move: (await search(...LEVELS[q.level] || LEVELS.easy)).move }
  }),
  'api/advice': (q) => at('', q.moves, async (p) => {
    if (!p.legal.includes(q.move)) throw new Error(ILLEGAL)
    const top = await search(20, 400), own = await search(20, 400, q.move)
    return { best: top.move, loss: top.move === q.move ? 0 : Math.max(0, top.score - own.score), reply: own.reply }
  }),
  async 'api/mate'(q) {
    const p = await puzzle(q), { moves } = q
    return at(p.sfen, moves, async (now) => {
      const out = { ok: true, check: false, mate: false, moves, position: now }
      if (!moves.length) return out
      const left = p.mate - Math.ceil(moves.length / 2)
      if (moves.length % 2 === 0 || left < 0) throw new Error("not the solver's move")
      out.check = now.check
      const v = prover()
      if (!now.check || !await v.falls(now, left)) return { ...out, ok: false }
      if (!now.legal.length) return { ...out, mate: true }
      const [move, next] = await v.reply(now, left)
      return { ...out, moves: [...moves, move], position: next }
    })
  },
  'api/mate/view': async (q) => at((await puzzle(q)).sfen, q.moves, (p) => p),
  async 'api/mate/line'(q) {
    const p = await puzzle(q), { moves } = q
    if (moves.length < p.line.length && moves.every((m, i) => m === p.line[i])) return { line: p.line.slice(moves.length) }
    return at(p.sfen, moves, async (now) => {
      const left = p.mate - moves.length / 2, v = prover()
      if (moves.length % 2 || left < 1) throw new Error("not the solver's turn")
      const won = await v.attacks(now, left, true)
      if (!won.length) throw new Error('no mate from here')
      return { line: await v.line(now, won[0], left) }
    })
  },
  'api/replay': (q) => at(q.mirror ? flip(q.sfen) : q.sfen, q.moves, (p) => p),
  'api/games': () => [],
  'api/record': async (q) => { await events('readwrite', (s) => { for (const e of q.events) s.put(e) }); return { saved: true } },
  'api/records': async () => (await events('readonly', (s) => s.getAll())).sort((a, b) => (a.at < b.at ? -1 : 1)).map(bareEvent),
}
/** For mac.js: what the server `to` does not have yet, and noting that it has it. */
export const unsent = async (to) => (await events('readonly', (s) => s.getAll())).filter((e) => e.kept !== to).sort((a, b) => (a.at < b.at ? -1 : 1)).map(bareEvent)
export const sent = (list, to) => events('readwrite', (s) => { for (const e of list) s.put({ ...e, kept: to }) })
export const ask = async (path, body) => structuredClone(await calls[path](body))
