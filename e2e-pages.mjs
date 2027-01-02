// Browser test of the public site: node e2e-pages.mjs [--relays] [screenshot folder]. Builds _site/, serves it under
// /ahiru-shogi/ as GitHub Pages does, and compares its engine with the app's. --relays also plays over the real public relays.
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { extname } from 'node:path'
import assert from 'node:assert/strict'
const require = createRequire((process.env.PLAYWRIGHT || `${homedir()}/Code/minimaton/main/e2e`) + '/x.js')
const { chromium } = require('playwright')
await import('./build-pages.mjs')
const relays = process.argv.includes('--relays'), shots = process.argv.slice(2).find((a) => a !== '--relays')
let bump = false
const types = { '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' }
const site = createServer((q, r) => {
  const path = new URL(q.url, 'http://x').pathname
  try {
    if (!path.startsWith('/ahiru-shogi/')) throw new Error('outside the site')
    const file = path === '/ahiru-shogi/' ? '/index.html' : path.slice(12), body = bump && file === '/sw.js' ? readFileSync('_site/sw.js', 'utf8').replace(/VERSION = '\w+'/, "VERSION = 'next'") : readFileSync(`_site${file}`)
    // The published page may reach only servers on a Tailscale network; here the test's own app stands in for one.
    r.writeHead(200, { 'Content-Type': types[extname(file)] || 'text/plain' }); r.end(file === '/index.html' ? String(body).replace('https://*.ts.net:*', 'https://*.ts.net:* http://127.0.0.1:18792') : body)
  } catch { r.writeHead(404); r.end() }
}).listen(18790, '127.0.0.1')
const SITE = process.env.SITE || 'http://127.0.0.1:18790/ahiru-shogi/' // SITE=https://… tests the published page
const APP = 'http://127.0.0.1:18791/'
const MAC = 'http://127.0.0.1:18792/' // takes what the public page saves; on its own, so that no other test sees that
const [app, mac] = [18791, 18792].map((port) => spawn(process.env.AHIRU || 'bin/ahiru', ['-local', '-addr', `127.0.0.1:${port}`, '-site', 'http://127.0.0.1:18790', '-data', mkdtempSync(`${tmpdir()}/ahiru-e2e-`)], { stdio: 'inherit' }))
// Two test browsers on one Mac cannot look up each other's hidden local addresses, so show them.
for (let i = 0; i < 50 && !(await fetch(APP).catch(() => null) && await fetch(MAC).catch(() => null)); i++) await new Promise((done) => setTimeout(done, 100))
process.on('exit', () => { app.kill(); mac.kill() })
const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] }), errors = []
const context = (o) => browser.newContext({ viewport: { width: 1200, height: 900 }, ...o })
async function open(c, url = SITE) {
  const page = await c.newPage()
  // Not errors of ours: a public relay that is down, and a direct link that ends because the other side left.
  page.on('console', (m) => m.type() === 'error' && !/WebSocket connection|relay|^RTCErrorEvent$/i.test(m.text()) && !m.location().url.endsWith(':18792/api/record') /* the test takes the Mac away */ && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(url); await page.locator('.sq').first().waitFor()
  return page
}
const status = (page, want) => page.waitForFunction((w) => new RegExp(w).test(document.getElementById('status').textContent), want.source, { timeout: 60000 })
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
const play = async (page, m) => { await page.click(`[data-at="${m.slice(0, 2)}"]`); await page.click(`[data-at="${m.slice(2, 4)}"]`) }
const count = (page, n) => page.waitForFunction((c) => document.querySelectorAll('#steps li').length === c, n)
const shot = (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })

/** The browser's engine and mate prover say what the app's say. */
async function agrees() {
  const c = await context(), page = await open(c)
  assert.equal(await page.evaluate(() => crossOriginIsolated), true)
  const puzzles = JSON.parse(readFileSync('static/puzzles.json')), some = [1, 2, 3].flatMap((n) => puzzles.filter((p) => p.mate === n).filter((_, i) => i % (n === 3 ? 12 : 30) === 0))
  const asks = [['api/position', { moves: [] }], ['api/position', { moves: ['7g7f', '3c3d', '8h2b+', '3a2b'] }], ['api/position', { moves: ['7g7f', '7g7f'] }], ['api/position', { moves: ['junk'] }]]
  for (const [i, p] of some.entries()) {
    const q = { puzzle: p.id, mirror: i % 2 === 1, moves: [] }
    const flip = (m) => !q.mirror ? m : m[1] === '*' ? m.slice(0, 2) + (10 - m[2]) + m.slice(3) : `${10 - m[0]}${m[1]}${10 - m[2]}${m.slice(3)}`
    asks.push(['api/mate', q], ['api/mate', { ...q, moves: [flip(p.line[0])] }], ['api/mate/line', q], ['api/replay', { sfen: p.sfen, mirror: q.mirror, moves: [flip(p.line[0])] }])
  }
  const ours = await page.evaluate(async (list) => { const { ask } = await import('/ahiru-shogi/engine.js'), out = []; for (const [path, q] of list) out.push(await ask(path, q).catch(() => 'refused')); return out }, asks)
  for (const [i, [path, q]] of asks.entries()) {
    const r = await fetch(APP + path, { method: 'POST', body: JSON.stringify(q) }), want = r.ok ? await r.json() : 'refused'
    for (const x of [want, ours[i]]) (x.position || x).legal?.sort()
    assert.deepEqual(ours[i], want, `${path} ${JSON.stringify(q)}`)
  }
  console.log(`the engines agree on ${asks.length} questions`)
  await c.close()
}
/** Every kind of training works without a server, and is in the history after a reload. */
async function trains() {
  const c = await context({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }), page = await open(c)
  await play(page, '2g2f'); await play(page, '7g7f')
  await tab(page, 'traps')
  await page.waitForFunction(() => !document.getElementById('hint').disabled); await page.click('#answer')
  await page.waitForFunction(() => document.getElementById('next').checkVisibility(), null, { timeout: 30000 })
  await tab(page, 'mates'); await page.waitForFunction(() => !document.getElementById('hint').disabled); await page.click('#answer')
  await page.waitForFunction(() => document.getElementById('next').checkVisibility())
  await tab(page, 'play'); await status(page, /^Your move/)
  await play(page, '2g2f'); await page.waitForFunction(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves.length === 2)
  await shot(page, 'pages-phone')
  await page.reload(); await status(page, /^Your move/)
  await tab(page, 'history'); await page.waitForFunction(() => document.querySelectorAll('#rows button').length === 4)
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#export')])
  assert.ok(JSON.parse(readFileSync(await file.path())).events.length >= 8)
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `${wide}px too wide`)
  await c.close()
}
/** The Memory section runs on the browser's own engine and data. */
async function memory() {
  const c = await context({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }), page = await open(c), own = (t) => page.click(`#own-buttons button:text-is("${t}")`)
  await tab(page, 'flash'); await own('Show the position'); await status(page, /^Put back/); await page.click('#palette button'); await page.click('[data-at="5e"]'); await own('Check'); await status(page, /^(All right|\d of 1 piece right)/)
  await tab(page, 'follow'); await set(page, '#mem-voice', 'off'); await status(page, /Learn this position/); await own('Hide it and listen'); await status(page, /^Build the position/)
  await tab(page, 'blind'); await status(page, /Learn the position/); await page.waitForFunction(() => document.querySelectorAll('.sq .piece').length); await own('Hide the pieces'); await own('Answer'); await status(page, /That was the mate/)
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `${wide}px too wide`)
  await c.close()
  console.log('the Memory section works')
}
/** One game by link. Both on the public page, or made in the app on the Mac and opened on the public page. */
async function friends(name, from, ca, cb, net) {
  const a = await open(ca, from + net); await tab(a, 'friends')
  if (from === APP) await a.selectOption('#friend-where', 'public')
  await a.selectOption('#friend-side', 'sente'); await a.click('#friend-new'); await status(a, /has not opened the link/)
  const link = await a.inputValue('#link'); assert.match(link, /#g=[0-9a-f]{32}\.gote$/)
  const hash = link.slice(link.indexOf('#')), b = await open(cb, SITE + net + hash)
  await status(b, /is to move\.$/); await status(a, /^Your move\.$/)
  assert.equal(await b.evaluate(() => location.hash), '')
  await shot(a, `public-${name}`)
  for (const [i, m] of ['7g7f', '3c3d', '2g2f'].entries()) { const now = i % 2 ? b : a; await status(now, /^Your move/); await play(now, m); await Promise.all([count(a, i + 1), count(b, i + 1)]) }
  // Gote goes away, comes back, and plays; sente plays while gote is away.
  await b.reload(); await count(b, 3); await play(b, '4c4d'); await Promise.all([count(a, 4), count(b, 4)])
  await b.goto('about:blank'); await status(a, /^Your move/); await play(a, '2f2e'); await count(a, 5); await status(a, /does not have the game open/)
  const b2 = await open(cb, SITE + net + hash); await count(b2, 5)
  await status(b2, /^Your move/); await b2.click('#resign'); await b2.click('#sure button[value=yes]')
  await status(a, /Resignation\. You win!/); await status(b2, /Resignation\. .* wins/)
  for (const p of [a, b2]) { await tab(p, 'history'); await p.waitForFunction((n) => document.querySelectorAll('#rows button').length === n, ca === cb ? 2 : 1); await p.click('#rows button'); await count(p, 5) }
  await a.close(); await b2.close()
  console.log(`a friend game works: ${name}`)
}
/** The installed app: it opens and trains without a network, and a new build is offered, not forced. */
async function offline() {
  const c = await context(), page = await open(c)
  const { icons, shortcuts } = await page.evaluate(async () => (await fetch('manifest.webmanifest')).json())
  for (const i of icons) assert.equal(await page.evaluate(async (s) => (await fetch(s)).status, i.src), 200, i.src)
  assert.ok(!shortcuts.some((s) => /record/.test(s.url)))
  const cdp = await c.newCDPSession(page)
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), [])
  await page.evaluate(async () => { const n = (await (await caches.open((await caches.keys())[0])).keys()).length; if (n < 30) throw new Error(`only ${n} files kept`) })
  await c.setOffline(true)
  await page.goto(`${SITE}?open=mates`); await page.waitForFunction(() => !document.getElementById('hint').disabled && /Every move gives check/.test(document.getElementById('status').textContent), null, { timeout: 30000 })
  assert.equal(await page.evaluate(() => crossOriginIsolated), true)
  await page.click('#answer'); await page.waitForFunction(() => document.getElementById('next').checkVisibility(), null, { timeout: 30000 })
  await tab(page, 'play'); await status(page, /^Your move/); await play(page, '2g2f'); await page.waitForFunction(() => JSON.parse(localStorage.getItem('ahiru-trainer')).moves.length === 2)
  await c.setOffline(false)
  if (!process.env.SITE) {
    bump = true // the site is deployed again
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update() })
    await page.locator('#update').waitFor(); await page.click('#update-now'); await page.locator('#update').waitFor({ state: 'hidden' })
    await status(page, /^Your move/)
    await page.waitForFunction(async () => (await caches.keys()).join() === 'ahiru-next')
  }
  await c.close()
  console.log('the app works offline and updates')
}
/** What is played on the public page is saved on your server: asked first, sent later when it was away, never twice. */
async function saves() {
  const c = await context(), page = await open(c), there = async () => (await (await fetch(`${MAC}api/records`, { method: 'POST', body: '{}' })).json()).filter((e) => mine.has(e.session))
  const mine = new Set(), sessions = async () => { for (const s of await page.evaluate(async () => (await (await import('/ahiru-shogi/engine.js')).ask('api/records', {})).map((e) => e.session))) mine.add(s) }
  await play(page, '2g2f')
  await page.evaluate(() => { location.hash = '#mac=https://evil.example' }); await page.waitForTimeout(200); assert.equal(await page.locator('#mac-sure').isVisible(), false)
  await page.evaluate(() => { location.hash = '#mac=http://127.0.0.1:18792' }); await page.locator('#mac-sure').waitFor(); assert.equal(await page.locator('#mac-host').textContent(), '127.0.0.1:18792')
  await sessions(); assert.equal((await there()).length, 0, 'nothing is sent before the answer')
  await page.click('#mac-sure button[value=yes]'); await page.getByText('Everything here is saved there too').waitFor(); await shot(page, 'pages-mac')
  assert.equal(await page.evaluate(() => location.hash), ''); assert.equal((await there()).length, 2, 'what was played before goes too')
  await c.route('http://127.0.0.1:18792/**', (r) => r.abort()) // the Mac is away
  await play(page, '4i5h').catch(() => {}); await play(page, '7g7f'); await page.getByText('waits here and is sent later').waitFor()
  await sessions(); const before = (await there()).length
  await c.unroute('http://127.0.0.1:18792/**'); await page.reload(); await page.waitForFunction(() => /saved there too/.test(document.getElementById('mac-state').textContent))
  await sessions(); const local = await page.evaluate(async () => (await (await import('/ahiru-shogi/engine.js')).ask('api/records', {}))), kept = await there()
  assert.ok(kept.length > before); assert.deepEqual(kept.map((e) => e.id).sort(), local.map((e) => e.id).sort()); assert.ok(local.every((e) => !('kept' in e)))
  await page.evaluate(() => { document.getElementById('mac-box').open = true }); await page.click('#mac-stop'); await play(page, '2f2e').catch(() => {}); await page.waitForTimeout(300); assert.equal((await there()).length, kept.length)
  await c.close()
  console.log('what is played here is saved on the Mac')
}
/** What a stranger with the link may not do: move for the other side, rewrite the game, or send nonsense. */
async function cheats() {
  const c = await context(), a = await open(c, `${SITE}?net=tabs`)
  await tab(a, 'friends'); await a.selectOption('#friend-side', 'sente'); await a.click('#friend-new'); await status(a, /has not opened/)
  const key = /#g=(\w+)/.exec(await a.inputValue('#link'))[1]
  const b = await c.newPage(); await b.goto(`${SITE}style.css`)
  await b.evaluate(async (k) => {
    const { joinRoom } = await import('/ahiru-shogi/vendor/p2p-core/p2p-core.js')
    window.room = joinRoom({ app: 'ahiru', room: k, password: k, protocol: 1, mode: 'tabs', server: false }); room.onMessage('state', () => {})
    await new Promise((done) => room.onPeerJoin(done))
  }, key)
  const say = async (d) => { await b.evaluate((x) => room.send('state', x), d); await a.waitForTimeout(400) }
  await say({ side: 'gote', moves: ['7g7f'], resigned: '' }); await count(a, 0)
  await say({ side: 'gote', moves: [], resigned: 'sente' }); await status(a, /^Your move/)
  await say({ side: 'gote', moves: ['<b>'.repeat(9)], resigned: '' }); await status(a, /^Your move|not agree/)
  await say({ side: 'gote', moves: [], resigned: '' }); await status(a, /^Your move/)
  await play(a, '7g7f'); await count(a, 1)
  await say({ side: 'gote', moves: ['7g7f', '3c3e'], resigned: '' }); await count(a, 1)
  await say({ side: 'gote', moves: ['2g2f', '3c3d'], resigned: '' }); await count(a, 1)
  await say({ side: 'gote', moves: ['7g7f', '3c3d'], resigned: '' }); await count(a, 2)
  await c.close()
  console.log('a cheating opponent gets nowhere')
}
try {
  const both = await context()
  const jobs = [agrees(), offline(), trains(), memory(), friends('public', SITE, both, both, '?net=tabs'), cheats()]
  if (!process.env.SITE) jobs.push(saves())
  if (relays) jobs.push(friends('from-the-app', APP, await context(), await context(), ''))
  await Promise.all(jobs)
  assert.deepEqual(errors, [])
  console.log('public site test passed')
} finally { await browser.close(); site.close(); app.kill(); mac.kill() }
