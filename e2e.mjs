// Browser test: node e2e.mjs [screenshot folder]. Starts its own copy of the app on a spare port.
// Playwright comes from PLAYWRIGHT (a folder holding node_modules), by default Minimaton's e2e folder.
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import assert from 'node:assert/strict'
const require = createRequire((process.env.PLAYWRIGHT || `${homedir()}/Code/minimaton/main/e2e`) + '/x.js')
const { chromium } = require('playwright')
const shots = process.argv[2], port = 18769, url = `http://127.0.0.1:${port}/`
const app = spawn(new URL('bin/ahiru', import.meta.url).pathname, ['-local', '-addr', `127.0.0.1:${port}`], { stdio: 'inherit' })
const browser = await chromium.launch()
const shot = (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
const errors = []
async function open(options) {
  const page = await (await browser.newContext(options)).newPage()
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  for (let i = 0; ; i++) { try { await page.goto(url); break } catch (e) { if (i > 30) throw e; await new Promise((r) => setTimeout(r, 100)) } }
  await page.locator('.sq').first().waitFor()
  return page
}
const play = async (page, move) => { await page.click(`[data-at="${move.slice(0, 2)}"]`); await page.click(`[data-at="${move.slice(2, 4)}"]`) }
const status = (page) => page.locator('#status').textContent()
const steps = await (async () => { const p = await open({}); const s = await p.evaluate(() => fetch('steps.json').then((r) => r.json())); await p.context().close(); return s })()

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
  await Promise.all([learn('sente', desk, 'desktop'), learn('gote', phone, 'phone'), game('sente', desk, 'desktop'), game('gote', phone, 'phone'), special()])
  assert.deepEqual(errors, [])
  console.log('browser test passed')
} finally { await browser.close(); app.kill() }
