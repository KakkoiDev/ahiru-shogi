// Makes the public site in _site/: the same trainer with the engine in the browser, for any static host and folder.
import { createHash } from 'node:crypto'
import { cpSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
process.chdir(import.meta.dirname)
rmSync('_site', { recursive: true, force: true })
cpSync('static', '_site', { recursive: true })
cpSync('pages', '_site', { recursive: true })
cpSync('LICENSE', '_site/LICENSE')
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self'; connect-src 'self' wss: https://*.ts.net:*; manifest-src 'self'; base-uri 'none'; form-action 'none'"
let page = readFileSync('_site/index.html', 'utf8')
const swap = (from, to) => { if (!page.includes(from)) throw new Error(`index.html has no ${from}`); page = page.replaceAll(from, to) }
swap('<html lang="en"', '<html lang="en" data-engine="browser"')
swap('<meta charset="utf-8">', `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">`)
for (const f of ['icon.svg', 'icon-apple.png', 'manifest.webmanifest']) swap(`href="/${f}"`, `href="${f}"`)
swap('<title>Ahiru trainer<', '<title>Ahiru shogi trainer<'); swap('href="/style.css"', 'href="style.css"'); swap('src="/app.js"', 'src="app.js"')
for (const f of ['recorder.js', 'offline.html']) rmSync(`_site/${f}`) // only the owner's server has these
writeFileSync('_site/index.html', page)
const manifest = JSON.parse(readFileSync('_site/manifest.webmanifest', 'utf8'))
manifest.shortcuts = manifest.shortcuts.filter((s) => !s.url.endsWith('=record'))
writeFileSync('_site/manifest.webmanifest', JSON.stringify(manifest, null, 1))
// The worker keeps every file the app uses; the version is made from their contents, so it changes exactly when they do.
const files = readdirSync('_site', { recursive: true }).map(String).filter((f) => statSync(`_site/${f}`).isFile() && /\.(html|js|css|json|svg|png|wasm|webmanifest)$/.test(f) && f !== 'sw.js' && !f.endsWith('package.json')).sort()
const worker = readFileSync('_site/sw.js', 'utf8'), hash = createHash('sha256').update(worker)
for (const f of files) hash.update(f).update(readFileSync(`_site/${f}`))
writeFileSync('_site/sw.js', worker.replace('__VERSION__', hash.digest('hex').slice(0, 12)).replace("['__FILES__']", JSON.stringify(files)))
