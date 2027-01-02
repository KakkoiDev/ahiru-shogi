// The public page keeps its history in the browser. When you connect it to your own server, every game and training also
// goes there, each time it can be reached over Tailscale. It only ever adds: nothing is read from the server.
const KEY = 'ahiru-mac', RETRY = 60000
const ADDRESS = /^(https:\/\/[\w-]+(\.[\w-]+)*\.ts\.net(:\d+)?|http:\/\/127\.0\.0\.1:\d+)$/
let $, choose, local, busy = false, again = false, timer
const address = () => { try { return localStorage.getItem(KEY) || '' } catch { return '' } }
const clean = (text) => { const t = text.trim().replace(/\/+$/, ''); return ADDRESS.test(t) ? t : ADDRESS.test(`https://${t}`) ? `https://${t}` : '' }

function say(text) {
  const to = address()
  $('mac-state').textContent = text
  $('mac-form').hidden = Boolean(to); $('mac-stop').hidden = !to
}
async function connect(to) {
  $('mac-host').textContent = new URL(to).host
  if (!await choose('mac-sure')) return
  localStorage.setItem(KEY, to)
  $('mac-box').open = true
  say('Connecting… If your browser asks whether this site may reach your local network, allow it: that is your own server.')
  sync()
}
/** From the link in the app on your server: #mac=https://… You are asked first, as anyone can make such a link. */
export function fromLink() {
  if (!location.hash.startsWith('#mac=')) return
  const to = clean(decodeURIComponent(location.hash.slice(5)))
  history.replaceState(null, '', location.pathname + location.search)
  if (to && to !== address()) connect(to)
}
/** Sends what the server does not have yet, oldest first. Sending twice does no harm: events have ids. */
export async function sync() {
  const to = address()
  if (!to) return
  if (busy) { again = true; return }
  busy = true; again = false; clearTimeout(timer)
  try {
    let list = await local.unsent(to)
    do { // an empty list too, so that the page knows whether the server is there
      const part = []
      for (let size = 0; list.length && part.length < 200; part.push(list.shift())) { size += JSON.stringify(list[0]).length; if (size > 200000 && part.length) break }
      const r = await fetch(`${to}/api/record`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: part }), credentials: 'omit', signal: AbortSignal.timeout(30000) })
      if (!r.ok) throw new Error(r.status)
      await local.sent(part, to)
    } while (list.length)
    if (address() === to) say(`Connected to ${new URL(to).host}. Everything here is saved there too.`)
  } catch {
    const n = (await local.unsent(to).catch(() => [])).length
    // Chrome asks before a public site may reach a private network; without that permission nothing gets through.
    const blocked = await navigator.permissions?.query({ name: 'local-network-access' }).then((p) => p.state !== 'granted', () => false)
    const why = blocked ? 'Your browser has to allow this site to reach your local network: say yes when it asks, or change it in the site settings next to the address. Tailscale has to be on too.' : 'It needs Tailscale switched on, signed in as the owner.'
    if (address() === to) say(`${new URL(to).host} cannot be reached now. ${n ? 'What you play waits here and is sent later.' : 'Nothing is waiting.'} ${why}`)
    timer = setTimeout(sync, RETRY)
  } finally { busy = false; if (again) sync() }
}
export function start(tools) {
  ({ $, choose, local } = tools)
  $('mac-box').hidden = false
  say('')
  $('mac-connect').onclick = () => { const to = clean($('mac-address').value); if (to) connect(to); else $('mac-state').textContent = 'That is not an address of your server. It ends in .ts.net, often with a number such as :8447.' }
  $('mac-stop').onclick = () => { localStorage.removeItem(KEY); clearTimeout(timer); say('Stopped. What is already saved there stays.') }
  addEventListener('online', sync)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync() })
  fromLink()
  sync()
}
