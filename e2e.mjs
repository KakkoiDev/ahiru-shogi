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
process.on('exit', () => { for (const app of apps) app.kill() }) // also when a check fails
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
/** Chooses a setting; on a phone it is in the options sheet, which closes by itself. */
const set = async (page, id, value) => {
  const sheet = await page.locator('#gear').isVisible()
  if (sheet) await page.click('#gear')
  await page.selectOption(id, value)
  if (sheet) assert.equal(await page.locator('#options').isVisible(), false, 'the sheet closes')
}
const tab = async (page, name) => {
  const group = { learn: 'learn', lines: 'learn', traps: 'learn', mates: 'puzzles', mistakes: 'puzzles', flash: 'memory', follow: 'memory', blind: 'memory', play: 'play', friends: 'play', record: 'games', history: 'games' }[name]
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
  await set(page, '#side', side)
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
  await set(page, '#side', side)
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
    await set(page, '#lesson', line.id)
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
    await set(page, '#lesson', trap.id)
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
  await set(page, '#length', String(length)); await idle(page)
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
  await tab(page, 'traps'); await set(page, '#lesson', traps[0].id)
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
/** On every phone, either way up, a screen shows the question, the whole board and all its buttons at once, above the sections. */
async function handy(width, height) {
  const page = await open({ viewport: { width, height }, hasTouch: true, isMobile: true })
  for (const name of ['learn', 'lines', 'traps', 'mates', 'flash', 'follow', 'blind', 'play', 'record']) {
    await tab(page, name); await idle(page); await page.waitForFunction(() => document.querySelector('.sq') && !/Loading/.test(document.getElementById('status').textContent))
    const where = `${name} at ${width}x${height}`
    const bad = await page.evaluate(() => {
      const box = (e) => e.getBoundingClientRect(), seen = (e) => e.offsetParent !== null, tabs = box(document.querySelector('.seg')), up = innerHeight > innerWidth
      const parts = [...document.querySelectorAll('#status, #board, .hand, .palette, .actions button, .sub button')].filter(seen)
      const over = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
      const out = parts.filter((e) => box(e).top < 0 || box(e).left < -1 || box(e).right > innerWidth + 1 || box(e).bottom > (up ? tabs.top : innerHeight) + 1)
      const hit = parts.filter((e) => e.closest('.actions, .sub')).filter((e) => parts.some((o) => o !== e && !o.contains(e) && over(box(e), box(o))))
      return [...out.map((e) => `${e.id || e.className || e.textContent} out of sight`), ...hit.map((e) => `${e.textContent} overlaps`)]
    })
    assert.deepEqual(bad, [], where); await fits(page, where)
  }
  // The options open from a button, and close by a press beside them.
  await tab(page, 'mates'); await page.click('#gear'); await page.locator('#hide').check(); await page.mouse.click(width / 2, 4)
  assert.equal(await page.locator('#options').isVisible(), false); await page.waitForFunction(() => /Find the mate|mate/i.test(document.getElementById('status').textContent))
  // Turned to a wide window, the settings are back in the page.
  await page.setViewportSize({ width: 1200, height: 900 }); await page.locator('#hide').waitFor(); assert.ok(await page.locator('#hide').isChecked())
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
/** What is on the board and in the hands now, as the page tells it to a screen reader. */
const look = (wait) => {
  if (wait && !document.querySelector('.sq .piece')) return false
  const of = (b) => b.ariaLabel.replace(/, wrong.*/, ''), held = (id) => [...document.querySelectorAll(`#${id} button:not(.add)`)].map((b) => of(b).replace(/ hand.*| in hand/, '').split(' ').slice(0, 2))
  return { board: [...document.querySelectorAll('.sq')].map(of).filter((t) => / (your|opponent's) /.test(t)).map((t) => t.split(', ')), mine: held('hand-bottom'), theirs: held('hand-top') }
}
const seen = (page) => page.evaluate(look)
const brush = (page, label) => page.click(`#palette button[aria-label="${label}"]`)
/** Puts pieces on the empty board as a person would: choose a kind, press its squares. */
async function put(page, want) {
  const flip = async (on) => { const b = page.locator('.flip'); if ((await b.getAttribute('aria-pressed') === 'true') !== on) await b.click() }
  for (const [at, what] of want.board.toSorted((a, b) => (a[1] < b[1] ? -1 : 1))) { await flip(/promoted/.test(what)); await brush(page, what[0].toUpperCase() + what.slice(1)); await page.click(`[data-at="${at}"]`) }
  await flip(false)
  for (const [side, id] of [['mine', 'hand-bottom'], ['theirs', 'hand-top']]) for (const [n, kind] of want[side]) { await brush(page, `Your ${kind}`); for (let i = 0; i < n; i++) await page.click(`#${id} .add`) }
}
const own = (page, text) => page.click(`#own-buttons button:text-is("${text}")`)
const says = (page, re) => page.waitForFunction((r) => new RegExp(r).test(document.getElementById('status').textContent), re.source)
/** Flash: right goes up, wrong goes down and is marked, a retry changes nothing, and all 40 pieces can be put back. */
async function flash(options, name) {
  const page = await open(options)
  await tab(page, 'flash'); await says(page, /You see 1 piece for 1 second/); await shot(page, `${name}-flash-ready`)
  const look = async (button) => {
    // Watch the board from before the press: the pieces are there for a moment only.
    await page.evaluate(() => { window.flashed = null; new MutationObserver((_, o) => { const s = document.getElementById('status').textContent; if (s === 'Look!') { window.t0 = performance.now(); window.flashed = [...document.querySelectorAll('.table button:not(#palette button)')].map((b) => b.ariaLabel) } else if (window.flashed) { window.t1 = performance.now(); o.disconnect() } }).observe(document.body, { childList: true, subtree: true, characterData: true }) })
    await own(page, button); await says(page, /^Put back/)
    const labels = await page.evaluate(() => window.flashed), cut = labels.findIndex((t) => /^\d[a-i],/.test(t)), end = labels.findLastIndex((t) => /^\d[a-i],/.test(t)) + 1
    const held = (l) => l.map((t) => t.split(' ').slice(0, 2))
    assert.equal((await seen(page)).board.length, 0, 'the pieces are gone')
    return { board: labels.slice(cut, end).filter((t) => !/empty/.test(t)).map((t) => t.split(', ')), theirs: held(labels.slice(0, cut)), mine: held(labels.slice(end)) }
  }
  const size = (w) => w.board.length + [...w.mine, ...w.theirs].reduce((a, [n]) => a + Number(n), 0)
  let want = await look('Show the position')
  for (const n of [1, 2, 3]) {
    assert.equal(size(want), n);
    await put(page, want); await own(page, 'Check'); await says(page, new RegExp(`All right. Up to level ${n + 1}`))
    want = await look('Next')
  }
  // Wrong: one pawn only. Down a level, marked, and both boards can be seen.
  await brush(page, 'Your pawn'); await page.click('[data-at="5e"]'); await own(page, 'Check'); await says(page, /of 4 pieces right.*Down to level 3/)
  assert.ok(await page.locator('.sq.miss').count() >= 2); assert.deepEqual(await seen(page), want); await shot(page, `${name}-flash-wrong`)
  await own(page, 'Show my answer'); assert.equal((await seen(page)).board.length, 1)
  assert.deepEqual(await look('Same again'), want, 'the same position'); await put(page, want); await own(page, 'Check'); await says(page, /All right. The level stays/)
  await set(page, '#mem-level', '40'); want = await look('Show the position'); assert.equal(size(want), 40)
  await put(page, want); await shot(page, `${name}-flash-full`); await fits(page, 'flash'); await own(page, 'Check'); await says(page, /All right. You stay on level 40/)
  await set(page, '#mem-seconds', '3'); await says(page, /You see 1 piece for 3 seconds/) // its own level
  await page.reload(); await says(page, /for 3 seconds/); await set(page, '#mem-seconds', '1'); await says(page, /You see 40 pieces/)
  await tab(page, 'history'); await page.selectOption('#filter', 'flash') // other tests may use the same server
  await page.waitForFunction(() => document.querySelectorAll('#rows button').length >= 6); await page.locator('#rows button', { hasText: '40 pieces' }).first().click(); await says(page, /40 pieces in 1 s: All right/); assert.equal(size(await seen(page)), 40)
  await page.context().close()
}
/** Follow the moves: the position is right when the page's own rules say so, by building and by naming squares. */
async function follow(options, name) {
  const page = await open(options)
  await tab(page, 'follow'); await says(page, /Learn this position/); await shot(page, `${name}-follow`)
  for (const n of [1, 2]) {
    await own(page, 'Hide it and listen'); await says(page, new RegExp(`^${n} of ${n}: [▲△]`))
    assert.equal((await seen(page)).board.length, 0); await says(page, /^Build the position/)
    await brush(page, 'Your king'); await page.click('[data-at="5e"]'); await own(page, 'Check'); await says(page, /pieces right/)
    const want = await seen(page); await page.waitForFunction((c) => document.querySelectorAll('#steps li').length === c, n === 1 ? 1 : 2)
    await own(page, 'Same again'); await says(page, /Learn this/); await own(page, 'Hide it and listen'); await says(page, /^Build/)
    await put(page, want); await own(page, 'Hear the moves again'); await says(page, /^1 of/); await says(page, /^Build.*40 of 40/)
    await own(page, 'Check'); await says(page, /All right. The level stays/)
    await set(page, '#mem-level', '2'); await says(page, /Learn this position/)
  }
  await set(page, '#mem-voice', 'en'); await set(page, '#mem-answer', 'quiz')
  await own(page, 'Hide it and listen'); await says(page, /^1 of 2: (You|Opponent): /); await says(page, /^What is on/); await shot(page, `${name}-follow-quiz`)
  for (let i = 0; i < 3; i++) await own(page, 'Empty square').catch(() => {})
  await says(page, /squares right. Down to level 1/)
  const marked = await page.locator('.sq.miss').evaluateAll((l) => l.map((b) => b.ariaLabel)); assert.ok(marked.length >= 1 && marked.every((t) => !/empty/.test(t)))
  await fits(page, 'follow')
  await tab(page, 'history'); await page.selectOption('#filter', 'follow'); await page.waitForFunction(() => document.querySelectorAll('#rows button').length >= 5); await page.locator('#rows button', { hasText: '2 moves' }).first().click(); await page.click('#last'); await says(page, /2 moves in the head/); assert.equal(await page.locator('#steps li').count(), 2)
  await page.context().close()
}
/** What is said, with a stand-in voice: test browsers have none. */
async function speaks() {
  const { words } = await import('./static/memory.js'), pos = { side: 'b', board: { '4i': 'G', '6i': 'G', '8h': 'B', '2b': '+r' }, hand: { b: { P: 1 }, w: {} } }
  const both = (legal, move, p = pos) => [true, false].flatMap((ja) => Object.values(words(p, legal, move, 'b', ja)))
  assert.deepEqual(both(['4i5h', '6i5h'], '4i5h'), ['▲５八金（49から）', 'せんて、ご、はち、きん。よん、きゅう、から', 'You: gold 5h from 4i', 'You, gold, 5 H, from 4 I'])
  assert.deepEqual(both(['4i4h'], '4i4h'), ['▲４八金', 'せんて、よん、はち、きん', 'You: gold 4h', 'You, gold, 4 H'])
  assert.equal(both(['8h2b', '8h2b+'], '8h2b+')[0], '▲２二角成'); assert.equal(both(['8h2b', '8h2b+'], '8h2b')[0], '▲２二角不成')
  assert.equal(both(['P*5e'], 'P*5e')[0], '▲５五歩打'); assert.equal(both(['2b2a'], '2b2a', { ...pos, side: 'w' })[0], '△２一龍')
  const page = await open({})
  await page.addInitScript(() => {
    window.said = []
    Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [{ lang: 'ja-JP', localService: true }, { lang: 'en-US', localService: true }], cancel() {}, speak(u) { said.push([u.lang, u.text]); setTimeout(() => u.onend(), 300) } } })
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } set voice(v) { this.v = v } }
  })
  await page.reload(); await page.locator('.sq').first().waitFor()
  await tab(page, 'follow'); await set(page, '#mem-level', '3'); await says(page, /Learn this/); await own(page, 'Hide it and listen'); await says(page, /^Build/)
  const ja = await page.evaluate(() => said.splice(0)); assert.equal(ja.length, 3); assert.ok(ja.every(([l, t]) => l === 'ja-JP' && /^(せんて|ごて)、[ぁ-ん、。]+$/.test(t)), JSON.stringify(ja))
  assert.equal(await page.locator('#advice').isVisible(), false)
  await set(page, '#mem-voice', 'en'); await own(page, 'Hear the moves again'); await says(page, /^1 of 3: (You|Opponent)/); await says(page, /^Build/)
  const en = await page.evaluate(() => said.splice(0)); assert.equal(en.length, 3); assert.ok(en.every(([l, t]) => l === 'en-US' && /^(You|Opponent), /.test(t)))
  await page.context().close()
}
/** Blind mate: nothing on the board says where the pieces are, wrong moves are refused, and the mate is played blind. */
async function blind(options, name) {
  const page = await open(options)
  let asked, moves = []
  page.on('response', async (r) => { if (r.url().endsWith('/api/mate')) { asked = r.request().postDataJSON(); const v = await r.json().catch(() => null); if (v?.ok) moves = v.moves } })
  await tab(page, 'blind'); await set(page, '#mem-look', '0'); await set(page, '#mem-voice', 'off')
  for (const n of [1, 2]) {
    await set(page, '#length', String(n)); await says(page, new RegExp(`Mate in ${n} .*then hide it`)); await page.waitForFunction(() => document.querySelectorAll('.sq .piece').length)
    const id = Number(/Puzzle (\d+)/.exec(await page.locator('#title').textContent())[1]), king = await page.locator('.sq[aria-label$="opponent\'s king"]').getAttribute('data-at'), before = await seen(page)
    await own(page, 'Hide the pieces'); await shot(page, `${name}-blind`)
    assert.equal(await page.locator('.sq .piece').count(), 0); assert.ok((await page.locator('.sq').evaluateAll((l) => l.map((b) => b.ariaLabel))).every((t) => /^\d[a-i]$/.test(t)))
    await play(page, king + '5e'); assert.match(await page.locator('#advice').textContent(), /not a legal move|not legal/)
    const peeked = page.waitForFunction(look, true); await own(page, 'Peek'); assert.deepEqual(await (await peeked).jsonValue(), before); await page.waitForFunction(() => !document.querySelectorAll('.sq .piece').length)
    // The defence has a choice, so the line is asked again after each reply.
    const names = { P: 'pawn', L: 'lance', N: 'knight', S: 'silver', G: 'gold', B: 'bishop', R: 'rook' }
    for (let i = 0; i < n; i++) {
      if (i) await says(page, /^Opponent: .*Your move/)
      const { line: [m] } = await page.evaluate((q) => fetch('api/mate/line', { method: 'POST', body: JSON.stringify(q) }).then((r) => r.json()), { puzzle: id, mirror: asked.mirror, moves })
      await page.click(m[1] === '*' ? `#hand-bottom button[aria-label="Drop a ${names[m[0]]}"]` : `[data-at="${m.slice(0, 2)}"]`); await page.click(`[data-at="${m.slice(2, 4)}"]`)
      if (await page.locator('#promote').isVisible()) await page.click(`#promote button[value="${m.slice(4)}"]`)
    }
    await says(page, /^Checkmate/); assert.ok(await page.locator('.sq .piece').count() > 5, 'the mate is shown')
  }
  await set(page, '#mem-look', '5'); await says(page, /disappears after 5/); await page.waitForFunction(() => document.querySelectorAll('.sq .piece').length); await page.waitForFunction(() => !document.querySelectorAll('.sq .piece').length)
  await own(page, 'Answer'); await says(page, /That was the mate/); await fits(page, 'blind')
  await tab(page, 'mates'); await idle(page); assert.ok(await page.locator('.sq .piece').count() > 5)
  await page.context().close()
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
  const memory = () => [flash(desk, 'desktop'), flash(phone, 'phone'), follow(desk, 'desktop'), follow(phone, 'phone'), blind(desk, 'desktop'), blind(phone, 'phone'), speaks()]
  if (process.env.ONLY === 'memory') await Promise.all(memory())
  else await Promise.all([learn('sente', desk, 'desktop'), learn('gote', phone, 'phone'), game('sente', desk, 'desktop'), game('gote', phone, 'phone'), special(),
    allLines(desk, 'desktop'), allTraps(phone, 'phone'), mates(1, desk, 'desktop1'), mates(2, phone, 'phone'), mates(3, desk, 'desktop'),
    withAFriend(), keeps(phone, 'phone'), recorder(desk, 'desktop'), recorder(phone, 'phone'), installs(),
    handy(390, 664), handy(393, 759), handy(375, 812), handy(844, 340), handy(667, 331),
    ...memory()])
  assert.deepEqual(errors.filter((e) => !/status of 503/.test(e)), [])
  console.log('browser test passed')
} finally { await browser.close(); for (const app of apps) app.kill() }
