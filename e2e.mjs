// Browser test: node e2e.mjs [screenshot folder]. Starts its own copies of the app on spare ports.
// Playwright comes from PLAYWRIGHT (a folder holding node_modules), by default Minimaton's e2e folder.
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import assert from 'node:assert/strict'
const require = createRequire((process.env.PLAYWRIGHT || `${homedir()}/Code/minimaton/main/e2e`) + '/x.js')
const { chromium } = require('playwright')
const shots = process.argv[2], ports = [18769, 18770, 18771, 18772] // a few copies, so that the tests do not wait for one engine
const apps = ports.map((port) => spawn(new URL(process.env.AHIRU || 'bin/ahiru', import.meta.url).pathname, ['-local', '-addr', `127.0.0.1:${port}`], { stdio: 'inherit' }))
let opened = 0
const browser = await chromium.launch()
const shot = (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
const errors = []
async function open(options) {
  const context = await browser.newContext(options)
  // The pauses between moves in a lesson are for people: a tenth is enough here.
  await context.addInitScript(() => { const real = setTimeout; window.setTimeout = (f, ms, ...rest) => real(f, ms / 10, ...rest) })
  const page = await context.newPage(), url = `http://127.0.0.1:${ports[opened++ % ports.length]}/`
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  for (let i = 0; ; i++) { try { await page.goto(url); break } catch (e) { if (i > 30) throw e; await new Promise((r) => setTimeout(r, 100)) } }
  await page.locator('.sq').first().waitFor()
  return page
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
  await page.click('[data-mode=play]')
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
  await page.click('[data-mode=lines]')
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
  await page.click('[data-mode=traps]')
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
  await page.click('[data-mode=mates]'); await idle(page)
  await page.selectOption('#length', String(length)); await idle(page)
  await shot(page, `${name}-mate`)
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
    allLines(desk, 'desktop'), allTraps(phone, 'phone'), mates(1, desk, 'desktop1'), mates(2, phone, 'phone'), mates(3, desk, 'desktop')])
  assert.deepEqual(errors, [])
  console.log('browser test passed')
} finally { await browser.close(); for (const app of apps) app.kill() }
