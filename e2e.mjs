// Browser test: node e2e.mjs [screenshot folder]. Starts its own copies of the app on spare ports.
// Playwright comes from PLAYWRIGHT (a folder holding node_modules), by default Minimaton's e2e folder.
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const require = createRequire((process.env.PLAYWRIGHT || `${homedir()}/Code/minimaton/main/e2e`) + '/x.js')
const { chromium } = require('playwright')
const shots = process.argv[2], ports = [18769, 18770, 18771, 18772, 18773, 18774] // a few copies, so that the tests do not wait for one engine
const apps = ports.map((port) => spawn(new URL(process.env.AHIRU || 'bin/ahiru', import.meta.url).pathname, ['-local', '-addr', `127.0.0.1:${port}`, '-data', mkdtempSync(`${tmpdir()}/ahiru-e2e-`)], { stdio: 'inherit' }))
let opened = 0
const browser = await chromium.launch()
const shot = (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
const errors = []
async function open(options, link) {
  const context = await browser.newContext(options)
  // The pauses between moves in a lesson are for people: a tenth is enough here.
  await context.addInitScript(() => { const real = setTimeout; window.setTimeout = (f, ms, ...rest) => real(f, ms / 10, ...rest) })
  const page = await context.newPage(), url = link || `http://127.0.0.1:${ports[opened++ % ports.length]}/`
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  for (let i = 0; ; i++) { try { await page.goto(url); break } catch (e) { if (i > 30) throw e; await new Promise((r) => setTimeout(r, 100)) } }
  await page.locator('.sq').first().waitFor()
  return page
}
/** Opens a screen: its section first, then the screen, when the section has more than one. */
const tab = async (page, name) => {
  const group = { learn: 'learn', lines: 'learn', traps: 'learn', mates: 'puzzles', mistakes: 'puzzles', play: 'play', friends: 'play', record: 'games', history: 'games' }[name]
  await page.click(`[data-group=${group}]`)
  const b = page.locator(`[data-mode=${name}]`); if (await b.isVisible()) await b.click()
}
const play = async (page, move) => { await page.click(`[data-at="${move.slice(0, 2)}"]`); await page.click(`[data-at="${move.slice(2, 4)}"]`) }
const status = (page) => page.locator('#status').textContent()
const first = await open({})
const [steps, lines, traps, puzzles] = await first.evaluate(() => Promise.all(['steps', 'lines', 'traps', 'puzzles'].map((n) => fetch(`${n}.json`).then((r) => r.json()))))
await first.context().close()
const idle = (page) => page.waitForFunction(() => !document.getElementById('hint').disabled || document.getElementById('next').checkVisibility())
const over = (page) => page.waitForFunction(() => document.getElementById('next').checkVisibility())
const fits = async (page, name) => { const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `${name}: page is ${wide}px too wide`) }
/** Any legal-looking move: a board move, a drop, and the promotion question. */
async function act(page, move) {
  await page.click(move[1] === '*' ? `#hand-bottom button[aria-label$=" ${{ P: 'pawn', L: 'lance', N: 'knight', S: 'silver', G: 'gold', B: 'bishop', R: 'rook' }[move[0]]} in hand"]` : `[data-at="${move.slice(0, 2)}"]`)
  await page.click(`[data-at="${move.slice(2, 4)}"]`)
  if (await page.locator('#promote').isVisible()) await page.click(`#promote button[value="${move.slice(4)}"]`)
}
const done = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('ahiru-trainer')).done)

async function learn(side, options, name) {
  const page = await open(options)
  await page.selectOption('#side', side)
  await shot(page, `${name}-start`)
  await play(page, side === 'sente' ? '7g7f' : '3c3d')
  assert.match(await page.locator('#advice').textContent(), /Not yet/)
  for (const s of steps[side]) await play(page, s.move)
  assert.match(await status(page), /The Duck is set/)
  assert.equal(await page.locator('.steps .done').count(), 10)
  const king = side === 'sente' ? '5h' : '5b'
  assert.match(await page.locator(`[data-at="${king}"]`).getAttribute('aria-label'), /your king/)
  await shot(page, `${name}-set`)
  await page.click('#undo')
  assert.match(await status(page), /Move 10 of 10/)
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  assert.ok(wide <= 0, `${name}: page is ${wide}px too wide`)
  await page.context().close()
}
async function game(side, options, name) {
  const page = await open(options)
  await tab(page, 'play')
  await page.selectOption('#side', side)
  const ready = () => page.waitForFunction(() => /^(Your move|You are in check)|win|wins|draw/.test(document.getElementById('status').textContent))
  for (let i = 0; i < 4; i++) {
    await ready()
    const next = page.locator('.steps .next b')
    if (!(await next.count())) break
    const [from, to] = (await next.textContent()).split('–')
    await play(page, from + to)
    await page.waitForFunction((n) => JSON.parse(localStorage.getItem('ahiru-trainer')).moves.length >= n, (i + 1) * 2)
  }
  await ready()
  await page.waitForTimeout(1000) // the advice
  await shot(page, `${name}-game`)
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves)
  await page.reload(); await ready()
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves), before, 'the game survives a reload')
  await page.click('#undo'); await page.waitForTimeout(300); await ready()
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves.length), before.length - 2)
  await page.context().close()
}
async function allLines(options, name) {
  const page = await open(options)
  await tab(page, 'lines')
  for (const line of lines) {
    await page.selectOption('#lesson', line.id)
    await idle(page)
    if (line === lines[0]) {
      await act(page, '9g9f')
      assert.match(await page.locator('#advice').textContent(), /something else/)
      await page.click('#hint'); await page.waitForFunction(() => /rook|pawn/.test(document.getElementById('advice').textContent))
      await page.click('#hint'); await page.waitForFunction(() => /2g–2f/.test(document.getElementById('advice').textContent))
    }
    for (let n = line.start.length % 2; n < line.moves.length; n += 2) {
      if ((line.start.length + n) % 2) continue
      await idle(page)
      await act(page, line.moves[n].move)
      await page.waitForFunction((c) => document.querySelectorAll('#steps li').length >= c, n + 1)
    }
    await over(page)
    assert.equal(await status(page), line.moves.at(-1).why)
    await fits(page, line.id)
  }
  await shot(page, `${name}-line`)
  assert.equal(Object.keys(await done(page)).length, lines.length)
  await page.context().close()
}
async function allTraps(options, name) {
  const page = await open(options)
  await tab(page, 'traps')
  for (const trap of traps) {
    await page.selectOption('#lesson', trap.id)
    await idle(page)
    await page.waitForFunction((ask) => document.getElementById('status').textContent === ask, trap.ask)
    await act(page, trap.mistake); await idle(page)
    assert.match(await page.locator('#advice').textContent(), /Look again/, trap.id)
    if (trap === traps[1]) await shot(page, `${name}-trap-wrong`)
    await act(page, trap.good[0]); await over(page)
    await page.waitForFunction((n) => document.querySelectorAll('#steps li').length === n, trap.after.length + 1)
    assert.ok((await status(page)).includes(trap.learned), trap.id)
    await page.waitForFunction((id) => JSON.parse(localStorage.getItem('ahiru-trainer')).done[`trap:${id}`], trap.id)
  }
  await shot(page, `${name}-trap`)
  await page.context().close()
}
async function mates(length, options, name) {
  const page = await open(options)
  // Read the puzzle from what the page asks the server.
  let asked
  page.on('request', (r) => { if (r.url().endsWith('/api/mate')) asked = r.postDataJSON() })
  const rest = (q) => page.evaluate((body) => fetch('api/mate/line', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json()), q)
  await tab(page, 'mates'); await idle(page)
  await page.selectOption('#length', String(length)); await idle(page)
  await shot(page, `${name}-mate`)
  // The question, the whole board and the first buttons are on the screen together.
  await page.evaluate(() => scrollTo(0, 0))
  for (const id of ['#status', '#board', '#hint']) assert.ok(await page.locator(id).evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight }), `${name}: ${id} is not in sight`)
  for (let n = 0; n < 3; n++) {
    await idle(page)
    const puzzle = puzzles.find((p) => p.id === asked.puzzle)
    assert.equal(puzzle.mate, length)
    assert.match(await status(page), new RegExp(`Mate in ${length}`))
    let moves = []
    for (let i = 0; i < length; i++) {
      await idle(page)
      if (await page.locator('#next').isVisible()) break
      const { line } = await rest({ ...asked, moves })
      await act(page, line[0])
      await page.waitForFunction((c) => document.querySelectorAll('#steps li').length > c, moves.length)
      await idle(page)
      moves = asked.moves
      if (line.length > 1) { // what the defence answered
        const v = await page.evaluate((body) => fetch('api/mate', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json()), asked)
        moves = v.moves
      }
    }
    await over(page)
    assert.equal(await status(page), 'Checkmate. Well done!')
    assert.equal(Object.keys(await done(page)).length, n + 1)
    await page.click('#next')
  }
  // Answer shows the mate, and does not count as solved.
  await idle(page); await page.click('#answer'); await over(page)
  assert.match(await status(page), /comes back later/)
  await page.waitForFunction(() => document.getElementById('next').checkVisibility())
  assert.equal(Object.keys(await done(page)).length, 3)
  await page.click('#new'); await idle(page); await page.click('#hint')
  await page.waitForFunction(() => /Look at the/.test(document.getElementById('advice').textContent))
  await fits(page, 'mates')
  await page.context().close()
}
/** Two people, one link: the owner creates a game, the guest opens the link, both move, one resigns. */
async function withAFriend() {
  const owner = await open({ viewport: { width: 1200, height: 900 } })
  await tab(owner, 'friends')
  await owner.selectOption('#friend-where', 'tailnet'); await owner.selectOption('#friend-side', 'sente')
  await owner.click('#friend-new')
  await owner.waitForFunction(() => /\/g\/\w{20,}$/.test(document.getElementById('link').value))
  assert.match(await status(owner), /has not opened the link yet/)
  await shot(owner, 'friends-owner')
  const link = await owner.inputValue('#link')
  const guest = await open({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }, link)
  await guest.waitForFunction(() => /is to move/.test(document.getElementById('status').textContent))
  assert.equal(await guest.locator('.seg, .sub').filter({ visible: true }).count(), 0, 'a guest sees only the game')
  assert.equal(await guest.locator('#invite').isVisible(), false)
  await owner.waitForFunction(() => document.getElementById('status').textContent === 'Your move.')
  const seen = (page, n) => page.waitForFunction((c) => document.querySelectorAll('#steps li').length === c, n)
  await play(guest, '3c3d'); assert.equal(await guest.locator('#steps li').count(), 0, 'not the guest\'s turn')
  const moves = ['7g7f', '3c3d', '2g2f', '4c4d']
  for (const [i, move] of moves.entries()) {
    const [now, then] = i % 2 ? [guest, owner] : [owner, guest]
    await now.waitForFunction(() => /^Your move/.test(document.getElementById('status').textContent))
    await play(now, move)
    await Promise.all([seen(now, i + 1), seen(then, i + 1)])
  }
  await shot(guest, 'friends-guest')
  await fits(guest, 'guest')
  // Both come back to the same game.
  await Promise.all([owner.reload(), guest.reload()])
  await Promise.all([seen(owner, 4), seen(guest, 4)])
  await guest.click('#resign'); await guest.click('#sure button[value=yes]')
  await owner.waitForFunction(() => /Resignation. You win!/.test(document.getElementById('status').textContent))
  assert.match(await status(guest), /wins/)
  assert.equal(await owner.locator('#invite').isVisible(), false)
  await tab(owner, 'history')
  await owner.waitForFunction(() => document.querySelectorAll('#rows button').length > 0)
  await owner.selectOption('#filter', 'friends')
  assert.match(await owner.locator('#rows button').first().textContent(), /a friend.*Resignation/)
  await owner.context().close(); await guest.context().close()
}
/** What was played and trained comes back in the history, wrong tries included, and can be stepped through. */
async function keeps(options, name) {
  const page = await open(options)
  await play(page, '2g2f'); await play(page, '7g7f')
  await tab(page, 'traps'); await page.selectOption('#lesson', traps[0].id)
  await page.waitForFunction((ask) => document.getElementById('status').textContent === ask, traps[0].ask); await idle(page)
  await act(page, traps[0].mistake); await idle(page); await act(page, traps[0].good[0]); await over(page)
  await page.waitForFunction((id) => JSON.parse(localStorage.getItem('ahiru-trainer')).done[`trap:${id}`], traps[0].id)
  await tab(page, 'mates'); await idle(page); await page.click('#answer'); await over(page)
  await tab(page, 'play')
  await page.waitForFunction(() => /^Your move/.test(document.getElementById('status').textContent))
  await play(page, '2g2f'); await page.waitForFunction(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves.length === 2)
  await page.reload(); await page.waitForFunction(() => /^Your move/.test(document.getElementById('status').textContent))
  await play(page, '2f2e'); await page.waitForFunction(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves.length === 4)
  await tab(page, 'history')
  await page.waitForFunction(() => document.querySelectorAll('#rows button').length >= 4)
  const session = async (kind, text) => { await page.selectOption('#filter', kind); const row = page.locator('#rows button').filter({ hasText: text }).first(); await row.click(); await page.locator('#forward').waitFor() }
  await session('play', 'Against the engine')
  assert.equal(await page.locator('#steps li').count(), 4, 'one game, before and after the reload')
  await session('learn', '1 wrong try')
  await session('mate', 'answer shown')
  const n = await page.locator('#steps li').count()
  for (let i = 0; i < n; i++) { await page.click('#forward'); await page.waitForFunction((c) => document.querySelectorAll('#steps .done, #steps .next').length === c, i + 1) }
  await page.waitForFunction(() => document.querySelector('.sq.check')) // the mate is on the board
  await session('trap', traps[0].title)
  assert.match(await status(page), /finished · 1 wrong try/)
  assert.equal(await page.locator('#steps .wrong').count(), 1)
  await page.click('#forward'); await page.click('#forward')
  await page.waitForFunction(() => /your rook/.test(document.querySelector('[data-at="8f"]').ariaLabel))
  await page.selectOption('#filter', '')
  await shot(page, `${name}-history`)
  await fits(page, 'history')
  const saved = await page.evaluate(() => fetch('/api/export').then((r) => r.json()))
  assert.ok(saved.events.length > 10)
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ahiru-records')).length), 0, 'nothing waits to be saved')
  await page.context().close()
}
/** A game put in by hand: both sides, a correction that keeps the later moves and one that does not, the opponent's name,
    the analysis, a puzzle from the mistake, and deleting it. */
async function recorder(options, name) {
  const page = await open(options), n = (c) => page.waitForFunction((x) => document.querySelectorAll('#steps li').length === x, c)
  const idle = () => page.waitForFunction(() => document.getElementById('board').ariaBusy === 'false')
  const put = async (moves, from = 0) => { for (const [i, m] of moves.entries()) { const at = m.slice(2, 4); await play(page, m); await page.waitForFunction(([sq, k]) => document.querySelector(`.sq.last[data-at="${sq}"]`) && document.querySelectorAll('#steps .done, #steps .next').length === k, [at, from + i + 1]); if (await page.locator('#promote').isVisible()) throw new Error('unexpected question'); await idle() } }
  const games = () => page.evaluate(() => fetch('/api/recorded', { method: 'POST', body: '{}' }).then((r) => r.json()))
  const kept = async (f) => { for (let i = 0; i < 100; i++) { const g = await games(); if (f(g)) return g; await page.waitForTimeout(100) } assert.fail(JSON.stringify(await games())) }
  await tab(page, 'mistakes'); await page.waitForFunction(() => /No mistakes here yet/.test(document.getElementById('status').textContent))
  await tab(page, 'record'); await page.waitForFunction(() => /first move/.test(document.getElementById('status').textContent)); await idle()
  await put(['7g7f', '3c3d', '6i7h'])
  await page.fill('#rec-opponent', 'Ken'); await page.locator('#rec-opponent').blur()
  await put(['9c9d'], 3)
  await page.click('#undo'); await n(3) // a wrong move taken back
  await idle(); await put(['1c1d', '9g9f'], 3); await n(5)
  await kept((g) => g.length === 1 && g[0].opponent === 'Ken' && g[0].moves.length === 5)
  // Correct move 3, the later ones fit; then move 1, and they do not (the bishop's way is shut).
  await page.click('#back'); await idle(); await page.locator('#steps button').nth(1).click(); await idle()
  await play(page, '2g2f'); await page.waitForFunction(() => /2 later moves still fit/.test(document.getElementById('advice').textContent)); await n(5)
  await page.click('#undo'); await idle(); await kept((g) => g[0].moves[2] === '6i7h')
  await page.locator('#steps button').nth(2).click(); await idle()
  await play(page, '2b8h'); await page.click('#promote button[value="+"]'); await n(5)
  await page.waitForFunction(() => /still fit/.test(document.getElementById('advice').textContent))
  await page.reload(); await n(5); await idle()
  await shot(page, `${name}-recorder`); await fits(page, 'recorder')
  await page.click('#analyse')
  await page.waitForFunction(() => /A mistake:/.test(document.getElementById('status').textContent), null, { timeout: 40000 }).catch(async (e) => { throw new Error(`${await status(page)} | ${await page.locator('#advice').textContent()} | ${JSON.stringify(await games())}`, { cause: e }) }) // the last move
  assert.equal(await page.locator('#steps .wrong').count(), 1)
  await page.locator('#steps button').nth(4).click(); await page.waitForFunction(() => /A mistake:/.test(document.getElementById('status').textContent))
  await shot(page, `${name}-analysed`); await fits(page, 'analysis')
  const [game_] = await games(), m = game_.analysis.mistakes[0]
  assert.equal(m.move, '9g9f')
  await tab(page, 'mistakes'); await page.waitForFunction(() => /was a mistake here/.test(document.getElementById('status').textContent) && !document.getElementById('hint').disabled)
  await play(page, '9g9f'); await page.waitForFunction(() => /what you played/.test(document.getElementById('advice').textContent))
  await shot(page, `${name}-mistake`)
  await act(page, m.best); await over(page)
  assert.match(await status(page), /Yes, the engine/); assert.match(await page.locator('#title').textContent(), /Ken, move 5 · 1 of 1 solved/)
  await tab(page, 'history'); await page.waitForFunction(() => document.querySelectorAll('#rows button').length > 0)
  await page.selectOption('#filter', 'mistake'); assert.match(await page.locator('#rows button').first().textContent(), /Against Ken, move 5.*solved · 1 wrong try/)
  // A second game is a game of its own; deleting one leaves the other.
  await tab(page, 'record'); await n(5); await idle(); await page.click('#record-new'); await n(0); await idle()
  await put(['2g2f']); await kept((g) => g.length === 2)
  await page.click('#remove-game'); await page.click('#remove button[value=""]'); assert.equal((await games()).length, 2)
  await page.locator('#rows button').filter({ hasText: 'Ken' }).click(); await n(5); await idle()
  await page.click('#remove-game'); await page.click('#remove button[value=yes]'); await n(0)
  const rest = await games(); assert.deepEqual(rest.map((g) => g.moves), [['2g2f']])
  await tab(page, 'mistakes'); await page.waitForFunction(() => /No mistakes here yet/.test(document.getElementById('status').textContent))
  // The Mac is away: the move waits in the browser and is saved after a reload.
  await tab(page, 'record'); await page.locator('#rows button').first().click(); await n(1); await idle()
  await page.route('**/api/recorded/save', (r) => r.fulfill({ status: 503, body: 'away' }))
  await play(page, '8c8d'); await page.waitForFunction(() => /Not saved yet/.test(document.getElementById('status').textContent))
  await page.unroute('**/api/recorded/save'); await page.reload(); await n(2); await kept((g) => g.length === 1 && g[0].moves.length === 2)
  // A new game is saved but the answer is lost: still one game after a reload, and the next move follows.
  await idle(); await page.click('#record-new'); await n(0); await idle()
  await page.route('**/api/recorded/save', async (r) => { await r.fetch(); await r.fulfill({ status: 503, body: 'lost' }) })
  await play(page, '7g7f'); await page.waitForFunction(() => /Not saved yet/.test(document.getElementById('status').textContent))
  await page.unroute('**/api/recorded/save'); await page.reload(); await n(1); await idle(); await play(page, '3c3d')
  await kept((g) => g.length === 2 && g.some((x) => x.moves.join() === '7g7f,3c3d'))
  await page.context().close()
}
/** The app installed from your own server: it can be installed, opens a screen from its menu, and says when the Mac is away. */
async function installs() {
  const page = await open({ viewport: { width: 375, height: 760 } }), c = page.context()
  await page.evaluate(() => navigator.serviceWorker.ready)
  const cdp = await c.newCDPSession(page)
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), [])
  await page.goto(`${new URL(page.url()).origin}/?open=record`); await page.waitForFunction(() => /first move/.test(document.getElementById('status').textContent))
  assert.equal(new URL(page.url()).search, '')
  await c.setOffline(true); await page.reload(); await page.getByText('Your Mac cannot be reached').waitFor()
  await shot(page, 'offline'); await fits(page, 'offline')
  await c.setOffline(false); await page.click('.button'); await page.locator('.sq').first().waitFor()
  await c.close()
}
// Given positions: promotion, a drop, mate and an illegal move.
async function special() {
  const page = await open({})
  const set = async (moves, level = 'gentle') => { await page.evaluate((m) => localStorage.setItem('ahiru-trainer', JSON.stringify(m)), { mode: 'play', side: 'sente', level, hints: false, moves }); await page.reload(); await page.waitForFunction(() => /^Your move|^You are in check|win/.test(document.getElementById('status').textContent)) }
  await set(['7g7f', '3c3d'])
  await play(page, '8h2b')
  await page.click('#promote button[value="+"]')
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves[2] === '8h2b+')
  await set(['7g7f', '3c3d', '8h2b+', '3a2b'])
  await page.click('#hand-bottom button'); assert.ok(await page.locator('.sq.can').count() > 20)
  await page.click('[data-at="5e"]')
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves[4] === 'B*5e')
  // The last move of this game is mate.
  const mate = ["5g5f", "9a9b", "6i6h", "7a6b", "2h5h", "6a7b", "5f5e", "3c3d", "9g9f", "3a4b", "8h9g", "9c9d", "4g4f", "5c5d", "9g4b+", "5a4b", "5e5d", "8a9c", "4i4h", "B*3f", "3g3f", "2b7g", "5d5c+", "4b3c", "8i7g", "6b5c", "2i3g", "3c4d", "B*2b", "2a3c", "4f4e"]
  await set(mate.slice(0, -1))
  await play(page, '4f4e')
  if (await page.locator('#promote').isVisible()) await page.click('#promote button[value=""]')
  await page.waitForFunction(() => document.getElementById('status').textContent === 'Checkmate. You win!')
  // An illegal move is refused.
  await set(['7g7f', '3c3d'])
  await play(page, '2g2e'); assert.match(await page.locator('#advice').textContent(), /not legal/)
  await page.context().close()
}
try {
  const desk = { viewport: { width: 1200, height: 900 } }, phone = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, colorScheme: 'dark' }
  await Promise.all([learn('sente', desk, 'desktop'), learn('gote', phone, 'phone'), game('sente', desk, 'desktop'), game('gote', phone, 'phone'), special(),
    allLines(desk, 'desktop'), allTraps(phone, 'phone'), mates(1, desk, 'desktop1'), mates(2, phone, 'phone'), mates(3, desk, 'desktop'),
    withAFriend(), keeps(phone, 'phone'), recorder(desk, 'desktop'), recorder(phone, 'phone'), installs()])
  assert.deepEqual(errors.filter((e) => !/status of 503/.test(e)), [])
  console.log('browser test passed')
} finally { await browser.close(); for (const app of apps) app.kill() }
