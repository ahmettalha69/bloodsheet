import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const ROOT_DIR = path.resolve(import.meta.dirname, '..')
const DIST_DIR = path.join(ROOT_DIR, 'dist')
const XLSX_PATH = path.join(ROOT_DIR, 'examples', 'matematikci_sayisal_analiz.xlsx')
const SHOT_DIR = process.env.BLOODSHEET_SHOTS_DIR || path.join(os.tmpdir(), 'bloodsheet-math-shots')

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wgsl': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
})

function locateBrowser() {
  const candidates = []
  if (process.env.BROWSER_BIN) candidates.push(process.env.BROWSER_BIN)
  const pf = process.env.ProgramFiles || 'C:\\Program Files'
  const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const localApp = process.env.LOCALAPPDATA || ''
  candidates.push(
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pfx86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ...(localApp ? [path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pfx86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ...(localApp ? [path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
  )
  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin
  }
  throw new Error('Neither Microsoft Edge nor Google Chrome was found.')
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function httpJsonRequest(port, reqPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, timeout: 3000 }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch (err) { reject(err) }
      })
    })
    req.on('timeout', () => req.destroy(new Error(`Timeout calling ${method} ${reqPath}`)))
    req.on('error', reject)
    req.end()
  })
}

async function startDistServer(distDir) {
  const indexHtml = path.join(distDir, 'index.html')
  const surfaceWasm = path.join(distDir, 'surface.wasm')
  if (!fs.existsSync(indexHtml) || !fs.existsSync(surfaceWasm)) {
    throw new Error(`Missing dist artifacts in ${distDir}`)
  }
  const distResolved = path.resolve(distDir)
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    let urlObj
    try { urlObj = new URL(req.url || '/', 'http://127.0.0.1') }
    catch { res.writeHead(400); res.end('Bad Request'); return }
    const reqPathname = decodeURIComponent(urlObj.pathname === '/' ? '/index.html' : urlObj.pathname)
    const fullPath = path.resolve(distResolved, reqPathname.replace(/^[/\\]+/, ''))
    const insideDist = fullPath === distResolved || fullPath.startsWith(distResolved + path.sep)
    if (!insideDist || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end('Not Found')
      return
    }
    const ext = path.extname(fullPath).toLowerCase()
    const body = fs.readFileSync(fullPath)
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    if (req.method === 'HEAD') res.end()
    else res.end(body)
  })
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    async close() {
      for (const s of sockets) { try { s.destroy() } catch {} }
      sockets.clear()
      await new Promise(resolve => server.close(() => resolve()))
    },
  }
}

function waitForDevToolsEndpoint(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let stderrText = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`Timed out waiting for DevTools URL.\n${stderrText}`))
    }, timeoutMs)
    const onData = chunk => {
      stderrText += chunk.toString('utf8')
      const match = stderrText.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s\r\n]+)/)
      if (match && !settled) {
        settled = true
        clearTimeout(timer)
        child.stderr.off('data', onData)
        resolve({ browserWsUrl: match[1], debugPort: Number(match[2]) })
      }
    }
    child.stderr.on('data', onData)
    child.once('error', err => { if (!settled) { settled = true; clearTimeout(timer); reject(err) } })
    child.once('exit', (code, signal) => {
      if (!settled) { settled = true; clearTimeout(timer); reject(new Error(`Browser exited (${code}/${signal})\n${stderrText}`)) }
    })
  })
}

async function resolvePageWebSocketUrl(debugPort, timeoutMs = 8000) {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    try {
      const targets = await httpJsonRequest(debugPort, '/json/list', 'GET')
      if (Array.isArray(targets)) {
        const page = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page) return page.webSocketDebuggerUrl
      }
    } catch {}
    await sleep(60)
  }
  throw new Error(`No debuggable page target on port ${debugPort}`)
}

async function createCdpSession(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', ev => reject(ev?.error || new Error('CDP WS error')), { once: true })
  })
  let seq = 0
  const pending = new Map()
  const listeners = new Map()
  ws.addEventListener('message', ev => {
    const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')
    let msg
    try { msg = JSON.parse(raw) } catch { return }
    if (msg.id !== undefined) {
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`))
      else entry.resolve(msg.result)
      return
    }
    if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params || {})
    }
  })
  const rejectAll = reason => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(reason)
      pending.delete(id)
    }
  }
  ws.addEventListener('close', () => rejectAll(new Error('CDP closed')))
  ws.addEventListener('error', () => rejectAll(new Error('CDP error')))

  return {
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, [])
      listeners.get(method).push(fn)
    },
    send(method, params = {}, timeoutMs = 15000) {
      const id = ++seq
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`CDP timeout: ${method}`))
        }, timeoutMs)
        pending.set(id, { method, resolve, reject, timer })
        ws.send(JSON.stringify({ id, method, params }))
      })
    },
    async evaluate(expression, awaitPromise = true) {
      const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise })
      if (res.exceptionDetails) {
        throw new Error(`Eval threw: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`)
      }
      return res.result?.value
    },
    close() {
      try { if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close() } catch {}
    },
  }
}

async function terminateBrowserProcess(child) {
  if (!child || child.exitCode !== null) return
  try { child.kill() } catch {}
  const exited = await Promise.race([
    new Promise(resolve => child.once('exit', () => resolve(true))),
    sleep(1200).then(() => false),
  ])
  if (!exited && child.pid && process.platform === 'win32') {
    try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
    await sleep(400)
  }
}

// Human input helpers
async function mouseMove(cdp, x, y, buttons = 0) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: buttons ? 'left' : 'none', buttons })
}

async function mouseClick(cdp, x, y, button = 'left', clickCount = 1) {
  const buttons = button === 'right' ? 2 : 1
  await mouseMove(cdp, x, y, 0)
  await sleep(30)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount })
  await sleep(40)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount })
  await sleep(80)
}

async function mouseDrag(cdp, x1, y1, x2, y2, steps = 12, stepDelay = 22) {
  await mouseMove(cdp, x1, y1, 0)
  await sleep(40)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 })
  await sleep(50)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const x = x1 + (x2 - x1) * t
    const y = y1 + (y2 - y1) * t
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
    await sleep(stepDelay)
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(120)
}

async function pressKey(cdp, key, code, vk, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  })
  await sleep(20)
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  })
  await sleep(35)
}

const PUNCT_KEYS = {
  '=': { code: 'Equal', vk: 187, shift: false },
  '+': { code: 'Equal', vk: 187, shift: true },
  '-': { code: 'Minus', vk: 189, shift: false },
  '(': { code: 'Digit9', vk: 57, shift: true },
  ')': { code: 'Digit0', vk: 48, shift: true },
  '/': { code: 'Slash', vk: 191, shift: false },
  '*': { code: 'Digit8', vk: 56, shift: true },
  ',': { code: 'Comma', vk: 188, shift: false },
  '.': { code: 'Period', vk: 190, shift: false },
  ':': { code: 'Semicolon', vk: 186, shift: true },
  ';': { code: 'Semicolon', vk: 186, shift: false },
  ' ': { code: 'Space', vk: 32, shift: false },
}

async function typeChar(cdp, ch) {
  const upper = ch.toUpperCase()
  const isAlpha = upper >= 'A' && upper <= 'Z'
  const isDigit = ch >= '0' && ch <= '9'
  const mapped = PUNCT_KEYS[ch]
  if (isAlpha || isDigit || mapped) {
    const code = isAlpha ? `Key${upper}` : isDigit ? `Digit${ch}` : mapped.code
    const vk = isAlpha ? upper.charCodeAt(0) : isDigit ? ch.charCodeAt(0) : mapped.vk
    const shift = isAlpha ? (ch === upper) : (mapped ? mapped.shift : false)
    const modifiers = shift ? 8 : 0
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: ch, code, text: ch, unmodifiedText: ch, modifiers,
      windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
    })
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: ch, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
    })
  } else {
    await cdp.send('Input.insertText', { text: ch })
  }
  await sleep(16)
}

async function typeString(cdp, str) {
  for (const ch of str) await typeChar(cdp, ch)
}

async function pressCtrlKey(cdp, letter) {
  const upper = letter.toUpperCase()
  const vk = upper.charCodeAt(0)
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key: 'Control', code: 'ControlLeft', modifiers: 2, windowsVirtualKeyCode: 17,
  })
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key: letter.toLowerCase(), code: `Key${upper}`, modifiers: 2, windowsVirtualKeyCode: vk,
  })
  await sleep(30)
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: letter.toLowerCase(), code: `Key${upper}`, modifiers: 2, windowsVirtualKeyCode: vk,
  })
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Control', code: 'ControlLeft', modifiers: 0, windowsVirtualKeyCode: 17,
  })
  await sleep(120)
}

async function saveShot(cdp, filename) {
  await sleep(150)
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const outPath = path.join(SHOT_DIR, filename)
  fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'))
  return outPath
}

async function getAccessElements(cdp) {
  return cdp.evaluate(`(() => {
    const els = [...document.querySelectorAll('#access button, #access input, #access-overlay button, #access-overlay input')];
    return els.map((e, idx) => {
      const r = e.getBoundingClientRect();
      return {
        idx,
        tag: e.tagName,
        parentId: e.closest('#access, #access-overlay')?.id || '',
        label: (e.getAttribute('aria-label') || e.textContent || '').trim(),
        val: e.value ?? '',
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    });
  })()`)
}

async function getFormulaBarValue(cdp) {
  return cdp.evaluate(`(() => {
    const inp = document.querySelector('#access input');
    return inp ? inp.value : null;
  })()`)
}

async function getDrawnTexts(cdp) {
  return cdp.evaluate(`(() => window.__bloodTexts ? window.__bloodTexts.slice() : [])()`)
}

async function clearDrawnTexts(cdp) {
  await cdp.evaluate(`(() => { window.__bloodTexts = []; })()`)
}

async function getCellRect(cdp, colLabel, rowLabel) {
  const els = await getAccessElements(cdp)
  const col = els.find(e => e.tag === 'BUTTON' && e.label === colLabel && e.y >= 105 && e.y <= 130 && e.h >= 18)
  const row = els.find(e => e.tag === 'BUTTON' && e.label === String(rowLabel) && e.x < 10 && e.w >= 30 && e.y >= 130)
  if (!col || !row) return null
  return {
    x: col.x,
    y: row.y,
    w: col.w,
    h: row.h,
    cx: Math.round(col.x + col.w / 2),
    cy: Math.round(row.y + row.h / 2),
    col,
    row,
  }
}

async function getColResizeHandle(cdp, colLabel) {
  const els = await getAccessElements(cdp)
  const colIdx = els.findIndex(e => e.tag === 'BUTTON' && e.label === colLabel && e.y >= 105 && e.y <= 130 && e.h >= 18)
  if (colIdx < 0) return null
  const col = els[colIdx]
  // Resize handle sits immediately after the column header button and is narrow (<= 14px)
  const handle = els.slice(colIdx + 1, colIdx + 4).find(e => e.tag === 'BUTTON' && e.label === '' && e.w > 0 && e.w <= 14 && Math.abs(e.y - col.y) <= 4)
  return handle ? { col, handle, cx: Math.round(handle.x + handle.w / 2), cy: Math.round(handle.y + handle.h / 2) } : null
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const browserBin = locateBrowser()
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodsheet-math-'))
  let distServer = null
  let browserProc = null
  let cdp = null

  const runtimeExceptions = []
  const consoleErrors = []
  const externalRequests = []
  const loadingFailures = []
  const requestUrlById = new Map()
  const results = []
  const observations = []
  const shots = []

  const record = (step, status, detail) => {
    results.push({ step, status, detail })
    console.log(`[${status}] ${step}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
  }

  try {
    distServer = await startDistServer(DIST_DIR)
    browserProc = spawn(
      browserBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-extensions',
        '--disable-component-update',
        '--disable-default-apps',
        '--metrics-recording-only',
        '--mute-audio',
        '--window-size=1280,800',
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    // Print every browser stderr line in case of crash
    browserProc.stderr.on('data', chunk => {
      const s = chunk.toString('utf8').trim()
      if (s && !s.includes('DevTools listening')) console.error(`[browser-stderr] ${s.slice(0, 300)}`)
    })
    console.error(`[browser-bin] ${browserBin}`)
    const { debugPort } = await waitForDevToolsEndpoint(browserProc)
    const pageWsUrl = await resolvePageWebSocketUrl(debugPort)
    browserProc.once('exit', (code, signal) => {
      console.error(`[browser-exit] code=${code} signal=${signal}`)
    })
    cdp = await createCdpSession(pageWsUrl)

    cdp.on('Runtime.exceptionThrown', p => {
      runtimeExceptions.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception')
    })
    cdp.on('Runtime.consoleAPICalled', p => {
      if (p.type === 'error') {
        consoleErrors.push((p.args || []).map(a => a.value ?? a.description ?? a.type).join(' '))
      }
    })
    cdp.on('Log.entryAdded', p => {
      if (p.entry?.level === 'error') consoleErrors.push(`${p.entry.source}: ${p.entry.text} (${p.entry.url || ''})`)
    })
    cdp.on('Network.requestWillBeSent', p => {
      const url = p.request?.url || ''
      if (p.requestId) requestUrlById.set(p.requestId, url)
      if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('data:') && !url.startsWith('blob:')) {
        externalRequests.push(url)
      }
    })
    cdp.on('Network.loadingFailed', p => {
      loadingFailures.push({ url: requestUrlById.get(p.requestId) || '', error: p.errorText })
    })

    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Network.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    // Note: pass READ_CLIPBOARD=1 to also query navigator.clipboard.readText()
    const readClip = async () => {
      if (process.env.READ_CLIPBOARD !== '1') return null
      return cdp.evaluate(`navigator.clipboard.readText().catch(() => null)`)
    }
    if (process.env.READ_CLIPBOARD === '1') {
      await cdp.send('Browser.grantPermissions', {
        origin: distServer.origin,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
      }).catch(() => {})
    }

    // Passive read-only observer of text drawn onto the 2D labels canvas so we can verify
    // exact rendered numeric output alongside screenshots and clipboard copy.
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__bloodTexts = [];
        window.__bloodTextLimit = 5000;
        const origFill = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function(text, x, y, maxWidth) {
          if (this.canvas && this.canvas.id === 'labels') {
            if (window.__bloodTexts.length > window.__bloodTextLimit) window.__bloodTexts.shift();
            window.__bloodTexts.push({ t: String(text), x: Math.round(x), y: Math.round(y) });
          }
          return origFill.call(this, text, x, y, maxWidth);
        };
      })()`,
    })

    // Step 1: Load app, assert light theme, 0 errors, 0 external network
    await cdp.send('Page.navigate', { url: `${distServer.origin}/` })
    const deadline = performance.now() + 12000
    while (performance.now() < deadline) {
      const ready = await cdp.evaluate(`(() => {
        const c = document.querySelector('#surface canvas');
        const btnCount = document.querySelectorAll('#access button').length;
        return document.readyState === 'complete' && !!c && c.width > 0 && btnCount > 5;
      })()`)
      if (ready) break
      await sleep(80)
    }
    await sleep(300)

    const themeInfo = await cdp.evaluate(`(() => ({
      hasThemeLight: document.documentElement.classList.contains('theme-light'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      errorHidden: document.getElementById('error')?.hidden === true,
    }))()`)
    assert.equal(themeInfo.hasThemeLight, true, 'Light theme should be default')
    assert.equal(themeInfo.errorHidden, true, 'Error banner should be hidden')
    record('1. App Load & Light Theme Default', 'PASS', themeInfo)

    // Step 2: Upload examples/matematikci_sayisal_analiz.xlsx via #csv-file-input
    const xlsxB64 = fs.readFileSync(XLSX_PATH).toString('base64')
    await clearDrawnTexts(cdp)
    await cdp.evaluate(`(() => {
      const inp = document.getElementById('csv-file-input');
      const bin = atob(${JSON.stringify(xlsxB64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'matematikci_sayisal_analiz.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }));
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await sleep(1600)

    const loadedStatus = await cdp.evaluate(`(() => {
      const texts = (window.__bloodTexts || []).map(o => o.t);
      const errHidden = document.getElementById('error')?.hidden === true;
      const saveStatus = document.getElementById('save-status');
      return {
        errHidden,
        saveStatusHidden: saveStatus?.hidden ?? true,
        saveStatusText: saveStatus?.textContent?.trim() || '',
        hasSinyalTab: texts.some(t => t.includes('Sinyal_Analiz')),
        hasIstatTab: texts.some(t => t.includes('Istatistik_Finans')),
        hasMatrisTab: texts.some(t => t.includes('Matris_ve_ODE')),
        loadedBanner: texts.find(t => t.includes('XLSX yüklendi')) || '',
        sampleCanvasErrors: texts.filter(t => /^#(NAME|VALUE|REF|DIV\\\/0|NUM|ERROR|N\\\/A)/.test(t)),
      };
    })()`)
    const shot1 = await saveShot(cdp, '01_math_loaded.png')
    shots.push(shot1)
    assert.equal(loadedStatus.errHidden, true, 'No error banner after XLSX load')
    assert.equal(loadedStatus.hasSinyalTab && loadedStatus.hasIstatTab && loadedStatus.hasMatrisTab, true, 'All 3 sheet tabs must appear')
    record('2. Upload matematikci_sayisal_analiz.xlsx', 'PASS', { ...loadedStatus, screenshot: shot1 })

    // Quick check of initial sheet summary cells (scroll to bottom/right after live formulas? First let's check live typing on visible empty cells!)
    // On Sinyal_Analiz, columns A..H are visible. Let's check if scrolling down or right lets us reach empty block K15:M20 or let's scroll right to columns K..M!
    // Actually let's scroll the grid horizontally right until M is visible, OR test typing in empty cells right on Sinyal_Analiz!
    // Let's also check if clicking the Name Box (x=25, y=94) works (just to observe UX).
    await clearDrawnTexts(cdp)
    await mouseClick(cdp, 25, 94)
    await sleep(150)
    const afterNameBoxClick = await cdp.evaluate(`document.activeElement?.tagName + ':' + (document.activeElement?.value || '')`)
    observations.push(`Name box click (25,94) activeElement=${afterNameBoxClick}`)

    // Step 3: Navigate right to empty columns (L15:M20 on Sinyal_Analiz) using horizontal scrollbar arrow
    const hArrowRight = (await getAccessElements(cdp)).find(e => e.tag === 'BUTTON' && e.label === '▶' && e.y >= 740 && e.y <= 760)
    const hArrowLeft = (await getAccessElements(cdp)).find(e => e.tag === 'BUTTON' && e.label === '◀' && e.y >= 740 && e.y <= 760)
    assert(hArrowRight && hArrowLeft, 'Horizontal scrollbar arrows must exist')

    const visibleCols = async () => (await getAccessElements(cdp))
      .filter(e => e.tag === 'BUTTON' && e.y >= 105 && e.y <= 130 && e.h >= 18 && /^[A-Z]+$/.test(e.label))
      .map(e => e.label)

    for (let tries = 0; tries < 20; tries++) {
      const lRect = await getCellRect(cdp, 'L', 15)
      const mRect = await getCellRect(cdp, 'M', 15)
      if (lRect && mRect && lRect.x >= 52 && mRect.x + mRect.w <= 1265) break
      console.error(`[step3] scroll try ${tries}: l=${!!lRect} m=${!!mRect} cols=${(await visibleCols()).join(',')}`)
      if (mRect && !lRect) {
        await mouseClick(cdp, hArrowLeft.x + Math.floor(hArrowLeft.w / 2), hArrowLeft.y + Math.floor(hArrowLeft.h / 2))
      } else {
        await mouseClick(cdp, hArrowRight.x + Math.floor(hArrowRight.w / 2), hArrowRight.y + Math.floor(hArrowRight.h / 2))
      }
      await sleep(100)
    }
    await sleep(200)
    observations.push(`Step 3 visible cols: ${(await visibleCols()).join(',')}`)
    // Ensure column M is wide enough to read scientific notation without clipping if needed? No, test default width first!

    // Note: keep a helper to type formula into M{row} and verify both formula bar & rendered text
    const tests = [
      { row: 15, label: 'SIN(PI()/6)', formula: '=SIN(PI()/6)', expected: 0.5, tol: 1e-6 },
      { row: 16, label: 'COS(0)+TAN(PI()/4)', formula: '=COS(0)+TAN(PI()/4)', expected: 2, tol: 1e-6 },
      { row: 17, label: 'SUMSQ(3,4,12)', formula: '=SUMSQ(3,4,12)', expected: 169, tol: 1e-6 },
      { row: 18, label: 'NORM.S.DIST(1.96,T)', formula: '=NORM.S.DIST(1.96,TRUE)', expected: 0.97500210485, tol: 1e-4 },
      { row: 19, label: 'T.DIST.RT(2.1,18)', formula: '=T.DIST.RT(2.1,18)', expected: 0.025045, tol: 2e-4 },
      { row: 20, label: 'NORM.DIST(-9,0,1,T)', formula: '=NORM.DIST(-9,0,1,TRUE)', expected: 1.1285884e-19, relTol: 0.05 },
    ]

    const formulaResults = []
    for (const t of tests) {
      const lRect = await getCellRect(cdp, 'L', t.row)
      const mRect = await getCellRect(cdp, 'M', t.row)
      if (!lRect || !mRect) {
        formulaResults.push({ ...t, status: 'FAIL', reason: `Cell L${t.row} or M${t.row} not visible in viewport` })
        continue
      }
      // Type descriptive label into L{row}
      console.error(`[step3] typing label into L${t.row} at (${lRect.cx},${lRect.cy})`)
      await mouseClick(cdp, lRect.cx, lRect.cy)
      await sleep(70)
      await typeString(cdp, t.label)
      await pressKey(cdp, 'Enter', 'Enter', 13)
      await sleep(90)

      // Type formula directly via keyboard into M{row}
      console.error(`[step3] typing formula ${t.formula} into M${t.row} at (${mRect.cx},${mRect.cy})`)
      await mouseClick(cdp, mRect.cx, mRect.cy)
      await sleep(80)
      await clearDrawnTexts(cdp)
      await typeString(cdp, t.formula)
      await pressKey(cdp, 'Enter', 'Enter', 13)
      await sleep(220)

      // Read rendered text near M{row} row y band
      const drawn = await getDrawnTexts(cdp)
      const cellTexts = drawn.filter(d => d.x >= mRect.x - 4 && d.x <= mRect.x + mRect.w + 8 && Math.abs(d.y - mRect.cy) <= 14)

      // Click back on M{row} to inspect formula bar and copy cell value via Ctrl+C
      await mouseClick(cdp, mRect.cx, mRect.cy)
      await sleep(100)
      const fbar = await getFormulaBarValue(cdp)
      console.error(`[step3] M${t.row} fbar=${fbar} rendered="${cellTexts.map(d=>d.t).join('|')}"`)
      const clipText = await readClip()
      if (clipText !== null) console.error(`[step3] M${t.row} clip="${clipText}"`)
      const renderedStr = cellTexts.length > 0 ? cellTexts[cellTexts.length - 1].t.trim() : ''

      // Parse numeric value flexibly (supports Turkish comma decimal and scientific notation)
      const parseNum = s => {
        if (!s) return NaN
        const clean = s.replace(/\s/g, '').replace(/,/g, '.')
        const n = Number(clean)
        return Number.isFinite(n) ? n : NaN
      }
      const valFromClip = parseNum(clipText)
      const valFromRender = parseNum(renderedStr)
      const measured = Number.isFinite(valFromRender) ? valFromRender : valFromClip
      let ok = false
      if (Number.isFinite(measured)) {
        if (t.relTol !== undefined) {
          ok = measured !== 0 && Math.abs(measured - t.expected) / Math.abs(t.expected) <= t.relTol
        } else {
          ok = Math.abs(measured - t.expected) <= t.tol
        }
      }
      formulaResults.push({
        cell: `M${t.row}`,
        formula: t.formula,
        formulaBar: fbar,
        renderedText: renderedStr,
        allCellTexts: cellTexts.map(d => d.t),
        clipboardText: clipText,
        expected: t.expected,
        measured: Number.isFinite(measured) ? measured : null,
        pass: ok,
      })
    }

    // Re-capture full labels text for Sinyal_Analiz summary M2:M13 too (also visible right above M15:M20!)
    const allTextsAfterFormulas = await getDrawnTexts(cdp)
    const mColAll = allTextsAfterFormulas.filter(d => {
      const mRect = d.x >= 900
      return mRect && d.y >= 135 && d.y <= 670
    })

    // Click an empty cell like L14 so M15:M20 aren't obscured by active selection styling
    const l14 = await getCellRect(cdp, 'L', 14)
    if (l14) await mouseClick(cdp, l14.cx, l14.cy)
    await sleep(200)
    const shot2 = await saveShot(cdp, '02_math_live_formulas.png')
    shots.push(shot2)

    const allFormulasPassed = formulaResults.every(r => r.pass)
    record(
      '3. Live Keyboard Formula Typing (6 Trig/Stat/Tail Functions)',
      allFormulasPassed ? 'PASS' : 'FAIL',
      { passed: formulaResults.filter(r => r.pass).length, total: formulaResults.length, formulaResults, screenshot: shot2 },
    )

    // Step 4: Switch to Matris_ve_ODE sheet tab, drag-select A2:C4, Ctrl+C, click empty E11, Ctrl+V
    const elsBeforeTab = await getAccessElements(cdp)
    const matrisTab = elsBeforeTab.find(e => e.tag === 'BUTTON' && e.label === 'Matris_ve_ODE' && e.y >= 760)
    assert(matrisTab, 'Matris_ve_ODE tab button must exist')
    await clearDrawnTexts(cdp)
    console.error(`[step4] clicking Matris_ve_ODE tab at (${matrisTab.x},${matrisTab.y})`)
    await mouseClick(cdp, matrisTab.x + Math.floor(matrisTab.w / 2), matrisTab.y + Math.floor(matrisTab.h / 2))
    await sleep(600)

    const colsAfterMatris = await visibleCols()
    observations.push(`Cols immediately after switching to Matris_ve_ODE: ${colsAfterMatris.join(',')}`)
    // Scroll left back to column A if sheet switch preserved horizontal scroll offset
    for (let tries = 0; tries < 20; tries++) {
      const aCheck = await getCellRect(cdp, 'A', 2)
      if (aCheck) break
      const leftBtn = (await getAccessElements(cdp)).find(e => e.tag === 'BUTTON' && e.label === '◀' && e.y >= 740 && e.y <= 760)
      if (!leftBtn) break
      await mouseClick(cdp, leftBtn.x + Math.floor(leftBtn.w / 2), leftBtn.y + Math.floor(leftBtn.h / 2))
      await sleep(80)
    }
    await sleep(200)

    const a2 = await getCellRect(cdp, 'A', 2)
    const c4 = await getCellRect(cdp, 'C', 4)
    const e11 = await getCellRect(cdp, 'E', 11)
    observations.push(`Matris_ve_ODE visible cols=${(await visibleCols()).join(',')}, a2=${JSON.stringify(a2 && {x:a2.cx,y:a2.cy})}, c4=${JSON.stringify(c4 && {x:c4.cx,y:c4.cy})}, e11=${JSON.stringify(e11 && {x:e11.cx,y:e11.cy})}`)
    assert(a2 && c4 && e11, `Expected A2, C4, E11 visible on Matris_ve_ODE; got a2=${!!a2}, c4=${!!c4}, e11=${!!e11}`)

    // Drag smoothly from A2 to C4
    await mouseDrag(cdp, a2.cx, a2.cy, c4.cx, c4.cy, 14, 24)
    await sleep(180)

    // Check selection status indicator from rendered footer text (e.g., "Seçim: A2:C4")
    const selTexts = (await getDrawnTexts(cdp)).map(d => d.t).filter(t => t.includes('Seçim') || t.includes('A2:C4'))

    // Press Ctrl+C
    await pressCtrlKey(cdp, 'c')
    await sleep(180)
    const matrixClip = await readClip()
    await sleep(120)

    // Click empty 3x3 block E11:G13 (NOTE: A11:B11 already contain 'Birim Matris İzi' and '=E7+F8+G9')
    await mouseClick(cdp, e11.cx, e11.cy)
    await sleep(120)
    await pressCtrlKey(cdp, 'v')
    await sleep(300)

    // Verify all 9 cells E11:G13 match [[6,-2,1],[-2,5,-1],[1,-1,4]]
    const expectedMatrix = [
      ['E', 11, '6'], ['F', 11, '-2'], ['G', 11, '1'],
      ['E', 12, '-2'], ['F', 12, '5'], ['G', 12, '-1'],
      ['E', 13, '1'], ['F', 13, '-1'], ['G', 13, '4'],
    ]
    const pastedCells = []
    for (const [col, row, exp] of expectedMatrix) {
      const rect = await getCellRect(cdp, col, row)
      await mouseClick(cdp, rect.cx, rect.cy)
      await sleep(70)
      const val = await getFormulaBarValue(cdp)
      pastedCells.push({ cell: `${col}${row}`, expected: exp, actual: val, pass: String(val).trim() === exp })
    }
    // Drag-highlight pasted E11:G13 slightly? No, leave E11 selected and take clean screenshot
    await mouseClick(cdp, e11.cx, e11.cy)
    await sleep(180)
    const shot3 = await saveShot(cdp, '03_math_matrix_drag_paste.png')
    shots.push(shot3)

    const matrixAllOk = pastedCells.every(c => c.pass)
    record(
      '4. Sheet Switch + Mouse Drag-Select A2:C4 + Ctrl+C / Ctrl+V to E11',
      matrixAllOk ? 'PASS' : 'FAIL',
      { selectionStatus: selTexts, matrixClip, pastedCells, note: 'Used empty block E11:G13 because A11:B11 hold Birim Matris Izi', screenshot: shot3 },
    )

    // Step 5: Human mouse column border drag-resize (A|B +80px) & horizontal/vertical scrollbar drag
    const handleBefore = await getColResizeHandle(cdp, 'A')
    assert(handleBefore, 'Column A|B resize handle must exist')
    const widthBefore = handleBefore.col.w
    await mouseDrag(cdp, handleBefore.cx, handleBefore.cy, handleBefore.cx + 80, handleBefore.cy, 12, 22)
    await sleep(250)
    const handleAfter = await getColResizeHandle(cdp, 'A')
    const widthAfter = handleAfter ? handleAfter.col.w : -1
    const widthDelta = widthAfter - widthBefore

    // Horizontal scrollbar track drag right and back left
    const elsScroll = await getAccessElements(cdp)
    const hTrack = elsScroll.find(e => e.tag === 'BUTTON' && e.label === '' && e.y >= 740 && e.y <= 760 && e.w > 400)
    const vTrack = elsScroll.find(e => e.tag === 'BUTTON' && e.label === '' && e.x >= 1255 && e.h > 200)
    let hScrollMoved = false
    let vScrollMoved = false
    if (hTrack) {
      const colHBefore = await getCellRect(cdp, 'H', 2)
      await mouseDrag(cdp, hTrack.x + 120, hTrack.y + Math.floor(hTrack.h / 2), hTrack.x + 520, hTrack.y + Math.floor(hTrack.h / 2), 10, 20)
      await sleep(200)
      const colHAfterRight = await getCellRect(cdp, 'H', 2)
      hScrollMoved = !!(colHBefore && (!colHAfterRight || colHAfterRight.x < colHBefore.x))
      // Drag back left
      await mouseDrag(cdp, hTrack.x + 520, hTrack.y + Math.floor(hTrack.h / 2), hTrack.x + 60, hTrack.y + Math.floor(hTrack.h / 2), 10, 20)
      await sleep(200)
      const colHAfterLeft = await getCellRect(cdp, 'H', 2)
      if (!hScrollMoved && colHAfterLeft && colHAfterRight) {
        hScrollMoved = colHAfterLeft.x !== colHAfterRight.x
      }
      observations.push(`H-scroll H.x before=${colHBefore?.x}, afterRight=${colHAfterRight?.x}, afterLeft=${colHAfterLeft?.x}`)
    }
    if (vTrack) {
      const row2Before = await getCellRect(cdp, 'A', 2)
      await mouseDrag(cdp, vTrack.x + Math.floor(vTrack.w / 2), vTrack.y + 80, vTrack.x + Math.floor(vTrack.w / 2), vTrack.y + 300, 8, 20)
      await sleep(200)
      const row2AfterDown = await getCellRect(cdp, 'A', 2)
      vScrollMoved = !row2AfterDown || (row2Before && row2AfterDown.y < row2Before.y)
      await mouseDrag(cdp, vTrack.x + Math.floor(vTrack.w / 2), vTrack.y + 300, vTrack.x + Math.floor(vTrack.w / 2), vTrack.y + 20, 8, 20)
      await sleep(200)
      observations.push(`V-scroll row2.y before=${row2Before?.y}, afterDown=${row2AfterDown?.y}`)
    }
    const resizeOk = widthDelta >= 60 && widthDelta <= 100
    record(
      '5. Mouse Column A|B Resize (+80px) & Scrollbar Drags',
      resizeOk ? 'PASS' : 'FAIL',
      { colAWidthBefore: widthBefore, colAWidthAfter: widthAfter, widthDelta, handleX: handleBefore.cx, hScrollMoved, vScrollMoved },
    )

    // Step 6a: Right-click context menu & Escape dismiss
    const ctxTarget = await getCellRect(cdp, 'B', 7) || { cx: 260, cy: 280 }
    await clearDrawnTexts(cdp)
    await mouseClick(cdp, ctxTarget.cx, ctxTarget.cy, 'right', 1)
    await sleep(250)
    const ctxEls = await getAccessElements(cdp)
    const ctxTexts = (await getDrawnTexts(cdp)).map(d => d.t)
    const ctxOpened = ctxTexts.some(t => /Kopyala|Yapıştır|Kes|Satır|Sütun|Temizle/i.test(t))
      || ctxEls.some(e => /Kopyala|Yapıştır|Kes|Satır|Sütun/i.test(e.label))
    const shot4 = await saveShot(cdp, '04_math_context_menu.png')
    shots.push(shot4)

    await pressKey(cdp, 'Escape', 'Escape', 27)
    await sleep(200)
    const ctxAfterEsc = await getAccessElements(cdp)
    const ctxClosed = !ctxAfterEsc.some(e => e.label === 'Kopyala' || e.label === 'Satır Ekle')
    record(
      '6a. Right-Click Context Menu & Escape Dismiss',
      ctxOpened && ctxClosed ? 'PASS' : 'FAIL',
      { ctxOpened, ctxClosed, ctxButtonsSample: ctxEls.filter(e => e.x >= ctxTarget.cx - 20 && e.x <= ctxTarget.cx + 240 && e.y >= ctxTarget.cy - 20 && e.y <= ctxTarget.cy + 340).map(e => e.label).slice(0, 12), screenshot: shot4 },
    )

    // Step 6b: Click Matematik ribbon tab, open Yüksek Matematik Laboratuvarı panel, switch sub-tabs
    const elsTop = await getAccessElements(cdp)
    const mathTab = elsTop.find(e => e.tag === 'BUTTON' && e.label === 'Matematik' && e.y < 40)
    assert(mathTab, 'Matematik ribbon tab button must exist')
    await mouseClick(cdp, mathTab.x + Math.floor(mathTab.w / 2), mathTab.y + Math.floor(mathTab.h / 2))
    await sleep(300)

    const elsMathRibbon = await getAccessElements(cdp)
    const mathRibbonLabels = elsMathRibbon.filter(e => e.tag === 'BUTTON' && e.y >= 40 && e.y <= 78).map(e => e.label)
    const labBtn = elsMathRibbon.find(e => e.tag === 'BUTTON' && /Laboratuvar|Lab|Yüksek|Kalkülüs/i.test(e.label) && e.y >= 40 && e.y <= 78)
    let labSubTabs = []
    const labTabShots = []
    if (labBtn) {
      await mouseClick(cdp, labBtn.x + Math.floor(labBtn.w / 2), labBtn.y + Math.floor(labBtn.h / 2))
      await sleep(350)
      const elsLab = await getAccessElements(cdp)
      const subTabNames = ['Kalkülüs', 'Regresyon', 'FFT', 'ODE', 'Matris']
      for (const name of subTabNames) {
        const curEls = await getAccessElements(cdp)
        const btn = curEls.find(e => e.tag === 'BUTTON' && e.label.includes(name) && e.y >= 70 && e.y <= 740)
        if (btn) {
          await mouseClick(cdp, btn.x + Math.floor(btn.w / 2), btn.y + Math.floor(btn.h / 2))
          await sleep(280)
          labSubTabs.push({ name, found: true, label: btn.label, x: btn.x, y: btn.y })
          if (name === 'FFT' || name === 'ODE' || name === 'Matris') {
            const p = await saveShot(cdp, `05_math_lab_${name.toLowerCase()}.png`)
            labTabShots.push(p)
          }
        } else {
          labSubTabs.push({ name, found: false })
        }
      }
      // Return to Kalkülüs for the canonical 05_math_lab_panel.png screenshot (or keep Matris? Let's save Kalkülüs)
      const backKalk = (await getAccessElements(cdp)).find(e => e.tag === 'BUTTON' && e.label.includes('Kalkülüs') && e.y >= 70 && e.y <= 740)
      if (backKalk) {
        await mouseClick(cdp, backKalk.x + Math.floor(backKalk.w / 2), backKalk.y + Math.floor(backKalk.h / 2))
        await sleep(300)
      }
    }
    const shot5 = await saveShot(cdp, '05_math_lab_panel.png')
    shots.push(shot5)
    const labOk = !!labBtn && labSubTabs.filter(t => t.found).length >= 3
    record(
      '6b. Matematik Ribbon Tab & Yüksek Matematik Laboratuvarı Sub-Tabs',
      labOk ? 'PASS' : 'FAIL',
      { mathRibbonLabels, labButton: labBtn ? labBtn.label : null, labSubTabs, screenshot: shot5, extraShots: labTabShots },
    )

    // Final runtime/console/network check
    const cleanOk = runtimeExceptions.length === 0 && consoleErrors.length === 0 && externalRequests.length === 0 && loadingFailures.length === 0
    record(
      '7. Zero Console/Runtime Errors & Zero External Network',
      cleanOk ? 'PASS' : 'FAIL',
      { runtimeExceptions, consoleErrors, externalRequests, loadingFailures },
    )

    console.log('\n=== SUMMARY ===')
    console.log(JSON.stringify({ results, observations, shots }, null, 2))

    if (results.some(r => r.status === 'FAIL')) {
      process.exitCode = 1
    }
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close', {}, 1200) } catch {}
      cdp.close()
    }
    await terminateBrowserProcess(browserProc)
    if (distServer) await distServer.close()
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }) } catch {}
  }
}

await main()
