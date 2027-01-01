// A game between two browsers with no server of ours: p2p-core finds the other player through public relays, then the
// two talk directly. Each side keeps the game, checks every move with its own engine, and catches up when both are here.
const KEY = 'ahiru-public'
// As on Schness: where a network blocks every direct link, the two talk through the owner's relay. It answers only the
// sites it lists, so no other site dials it.
const RELAY = 'wss://p2p-core-cloudflare.kakkoidev.workers.dev', RELAY_SITES = ['https://kakkoidev.github.io']
const ROOM = /^[0-9a-f]{32}$/, LINK = /^#g=([0-9a-f]{32})\.(sente|gote)$/
const other = (side) => (side === 'sente' ? 'gote' : 'sente')
const bare = (sfen) => sfen.slice(0, sfen.lastIndexOf(' '))
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {} } catch { return {} } }
const store = (g) => localStorage.setItem(KEY, JSON.stringify({ ...load(), [g.id]: g }))

export const isPublic = (id) => id.startsWith('p-')
export const link = (site, g) => `${site}#g=${g.id.slice(2, 34)}.${other(g.you)}`
export const list = () => Object.values(load()).map(view)

const make = (room, you, guest) => {
  const g = { id: `p-${room}-${you}`, you, guest, moves: [], resigned: '', joined: guest, created: new Date().toISOString(), ended: '', winner: '', reason: '', logged: 0 }
  store(g)
  return g.id
}
export function create(side) {
  if (side === 'random') side = crypto.getRandomValues(new Uint8Array(1))[0] % 2 ? 'sente' : 'gote'
  return make(crypto.randomUUID().replaceAll('-', ''), side, false)
}
/** The game of an invite link, kept from an earlier visit or new. */
export function fromLink(hash) {
  const [, room, side] = LINK.exec(hash) || []
  if (!room) return ''
  const id = `p-${room}-${side}`
  return load()[id] ? id : make(room, side, true)
}
function view(g) {
  return { id: g.id, you: g.you, opponent: 'Your opponent', joined: g.joined, here: false, created: g.created, ended: g.ended, moves: g.moves, winner: g.winner, reason: g.reason, public: true, guest: g.guest }
}

/** How the game stands after the last position, by the same rules as games.go. */
export function result(plies) {
  const n = plies.length - 1, now = plies[n], moved = n % 2 ? 'sente' : 'gote'
  if (!now.legal.length) return { winner: moved, reason: now.check ? 'mate' : 'stuck' }
  const same = plies.flatMap((p, i) => (bare(p.sfen) === bare(now.sfen) ? [i] : []))
  if (same.length < 4) return null
  const always = (odd) => plies.every((p, i) => i <= same[0] || i % 2 !== odd || p.check)
  if (always(1)) return { winner: 'gote', reason: 'perpetual' }
  if (always(0)) return { winner: 'sente', reason: 'perpetual' }
  return { winner: '', reason: 'repetition' }
}

/**
 * Opens the game and its connection. `ask` is the rulebook, `changed` gets the game after every change, and `log` what
 * was played. Returns what the board can do.
 */
export async function open(id, { ask, changed, log, mode = 'online' }) {
  const g = load()[id]
  if (!g || !ROOM.test(id.slice(2, 34))) throw new Error('there is no such game')
  const plies = []
  let rev = 0, closed = false, problem = '', route = null, work = Promise.resolve()
  const here = new Set()
  const tell = () => { if (!closed) changed({ ...view(g), here: here.size > 0, rev: ++rev, position: plies.at(-1), problem, route }) }
  const keep = () => { if (!closed) store(g) }
  const position = (moves) => ask('api/position', { moves })
  /** Plays moves that are known to follow the game; an illegal one changes nothing. */
  async function add(moves) {
    for (const m of moves) {
      if (g.ended) return
      if (!plies.at(-1).legal.includes(m)) throw new Error('that move is not legal here')
      const p = await position([...g.moves, m])
      plies.push(p); g.moves = [...g.moves, m]
      const r = result(plies)
      if (r) Object.assign(g, r, { ended: new Date().toISOString() })
    }
    write()
  }
  function resign(side) { if (!g.ended) { Object.assign(g, { resigned: side, winner: other(side), reason: 'resign', ended: new Date().toISOString() }); write() } }
  function write() {
    log(g); g.logged = g.moves.length
    keep()
  }
  for (let n = 0; n <= g.moves.length; n++) plies.push(await position(g.moves.slice(0, n)))

  const { joinRoom } = await import('./vendor/p2p-core/p2p-core.js')
  const key = id.slice(2, 34)
  const room = joinRoom({
    app: 'ahiru', room: key, password: key, protocol: 1, mode, server: RELAY_SITES.includes(location.origin) ? { url: RELAY, roomInUrl: true } : false, maxPeers: 4, rateLimit: 10,
    validate: { state: (d) => (d?.side === 'sente' || d?.side === 'gote') && Array.isArray(d.moves) && d.moves.length <= 600 && d.moves.every((m) => typeof m === 'string' && m.length < 6) && ['', 'sente', 'gote'].includes(d.resigned) },
  })
  const say = (to) => { if (!closed) room.send('state', { side: g.you, moves: g.moves, resigned: g.resigned }, to).catch(() => {}) }
  const serial = (f) => { const out = work.then(f); work = out.catch(() => {}); return out }
  room.onPeerJoin((peer) => say(peer))
  const look = async () => { // how the link runs, measured and not assumed
    const [peer] = here, now = peer ? await room.route(peer).catch(() => null) : null
    const next = now && { path: now.transport === 'server' ? 'server' : now.transport === 'tabs' ? 'tabs' : now.path, rtt: now.rtt ?? null }
    if (next?.path !== route?.path || (next?.rtt && !route?.rtt)) { route = next; tell() } // not at every change of the time: each news draws the board
  }
  const looking = setInterval(look, 3000)
  room.onPeerLeave((peer) => { if (here.delete(peer)) tell() })
  room.onMessage('state', (d, from) => serial(async () => {
    if (closed || d.side === g.you) return // another tab of this player
    if (!here.has(from)) { here.add(from); look() }
    if (!g.joined) { g.joined = true; keep() }
    const n = g.moves.length, more = d.moves.length - n
    const same = d.moves.slice(0, n).join() === g.moves.slice(0, d.moves.length).join()
    // The other side may add its own next move, and nothing for us. Only an empty board that came from the link, such as
    // the same link on a new device, takes the whole game.
    const theirs = (n % 2 ? 'gote' : 'sente') !== g.you
    problem = ''
    if (!same || (more > 0 && !(more === 1 && theirs) && !(g.guest && n === 0))) problem = 'The two boards do not agree. Start a new game.'
    else {
      try {
        if (more > 0) await add(d.moves.slice(n))
        if (d.resigned === d.side || (d.resigned && g.guest && n === 0)) resign(d.resigned)
      } catch (error) { problem = `Your opponent's move did not arrive well (${error.message}).` }
      if (more < 0 || (g.resigned && !d.resigned)) say(from)
    }
    tell()
  }))
  tell()
  return {
    move: (m) => serial(async () => {
      if (g.ended || (g.moves.length % 2 ? 'gote' : 'sente') !== g.you) throw new Error('it is not your turn')
      await add([m]); say(); tell()
    }),
    resign: () => serial(async () => { resign(g.you); say(); tell() }),
    close() { closed = true; clearInterval(looking); room.leave() },
  }
}
