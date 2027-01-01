// Makes the public site in _site/: the same trainer with the engine in the browser, for any static host and folder.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
process.chdir(import.meta.dirname)
rmSync('_site', { recursive: true, force: true })
cpSync('static', '_site', { recursive: true })
cpSync('pages', '_site', { recursive: true })
cpSync('LICENSE', '_site/LICENSE')
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self'; connect-src 'self' wss:; base-uri 'none'; form-action 'none'"
let page = readFileSync('_site/index.html', 'utf8')
const swap = (from, to) => { if (!page.includes(from)) throw new Error(`index.html has no ${from}`); page = page.replaceAll(from, to) }
swap('<html lang="en"', '<html lang="en" data-engine="browser"')
swap('<meta charset="utf-8">', `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">`)
swap('href="/icon.svg"', 'href="icon.svg"'); swap('href="/style.css"', 'href="style.css"'); swap('src="/app.js"', 'src="app.js"')
rmSync('_site/recorder.js') // only the owner's server records games
writeFileSync('_site/index.html', page)
