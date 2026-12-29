// Live human-like browser UI test for BloodSheet using the Industrial Engineering workbook.
// Uses only Node built-ins + headless Edge/Chrome CDP against dist/.
// Screenshots are saved strictly outside the repo in the requested scratch directory.
// Run from repository root:
//   node scripts/human-test-ie.mjs

import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const ROOT_DIR = path.resolve(import.meta.dirname, '..')
const DIST_DIR = path.join(ROOT_DIR, 'dist')
const XLSX_PATH = path.join(ROOT_DIR, 'examples', 'endustri_muhendisi_uretim_hatti.xlsx')
const SHOTS_DIR = process.env.BLOODSHEET_SHOTS_DIR || path.join(os.tmpdir(), 'bloodsheet-ie-shots')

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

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
  throw new Error(`No Edge/Chrome binary found. Checked: ${candidates.join(', ')}`)
}

function httpJsonRequest(port, reqPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, timeout: 3000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch (err) {
          reject(err)
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error(`Timeout ${method} ${reqPath}`)))
    req.on('error', reject)
    req.end()
  })
}

async function startDistServer(distDir) {
  const distResolved = path.resolve(distDir)
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    let urlObj
    try {
      urlObj = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      res.writeHead(400)
      res.end('Bad Request')
      return
    }
    const reqPathname = decodeURIComponent(urlObj.pathname === '/' ? '/index.html' : urlObj.pathname)
    const rel = reqPathname.replace(/^[/\\]+/, '')
    const fullPath = path.resolve(distResolved, rel)
    const inside = fullPath === distResolved || fullPath.startsWith(distResolved + path.sep)
    if (!inside || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.writeHead(404)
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
  server.on('connection', (sock) => {
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    async close() {
      for (const s of sockets) {
        try { s.destroy() } catch {}
      }
      sockets.clear()
      await new Promise((resolve) => server.close(() => resolve()))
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
      reject(new Error(`Timed out waiting for DevTools URL:\n${stderrText}`))
    }, timeoutMs)
    const onData = (chunk) => {
      stderrText += chunk.toString('utf8')
      const m = stderrText.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s\r\n]+)/)
      if (m && !settled) {
        settled = true
        clearTimeout(timer)
        child.stderr.off('data', onData)
        resolve({ debugPort: Number(m[2]) })
      }
    }
    child.stderr.on('data', onData)
    child.once('exit', (code) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error(`Browser exited early (${code}):\n${stderrText}`))
      }
    })
  })
}

async function resolvePageWebSocketUrl(debugPort, timeoutMs = 8000) {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    try {
      const targets = await httpJsonRequest(debugPort, '/json/list', 'GET')
      if (Array.isArray(targets)) {
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page) return page.webSocketDebuggerUrl
      }
    } catch {}
    await sleep(60)
  }
  throw new Error(`No CDP page target found on port ${debugPort}`)
}

async function createCdpSession(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true })
    ws.addEventListener('error', (ev) => reject(ev?.error || new Error('CDP WS error')), { once: true })
  })
  let seq = 0
  const pending = new Map()
  const listeners = new Map()
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'))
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
      try { ws.close() } catch {}
    },
  }
}

async function terminateBrowserProcess(child) {
  if (!child || child.exitCode !== null) return
  try { child.kill() } catch {}
  const exited = await Promise.race([
    new Promise((resolve) => child.once('exit', () => resolve(true))),
    sleep(1200).then(() => false),
  ])
  if (!exited && child.pid && process.platform === 'win32') {
    try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  }
}

async function saveScreenshot(cdp, filename) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const outPath = path.join(SHOTS_DIR, filename)
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'))
  return outPath
}

async function mouseMove(cdp, x, y, buttons = 0) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons })
}

async function mouseDown(cdp, x, y, button = 'left', buttons = 1, clickCount = 1) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount })
}

async function mouseUp(cdp, x, y, button = 'left', buttons = 0, clickCount = 1) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons, clickCount })
}

async function mouseClick(cdp, x, y, button = 'left') {
  const mask = button === 'right' ? 2 : 1
  await mouseMove(cdp, x, y, 0)
  await sleep(30)
  await mouseDown(cdp, x, y, button, mask, 1)
  await sleep(40)
  await mouseUp(cdp, x, y, button, 0, 1)
  await sleep(90)
}

async function mouseDrag(cdp, x0, y0, x1, y1, steps = 10) {
  await mouseMove(cdp, x0, y0, 0)
  await sleep(40)
  await mouseDown(cdp, x0, y0, 'left', 1, 1)
  await sleep(40)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const x = x0 + (x1 - x0) * t
    const y = y0 + (y1 - y0) * t
    await mouseMove(cdp, x, y, 1)
    await sleep(25)
  }
  await mouseUp(cdp, x1, y1, 'left', 0, 1)
  await sleep(140)
}

async function pressCtrlKey(cdp, key, code, vk) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Control',
    code: 'ControlLeft',
    modifiers: 2,
    windowsVirtualKeyCode: 17,
    nativeVirtualKeyCode: 17,
  }, 5000)
  await sleep(20)
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    modifiers: 2,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  }, 5000)
  await sleep(25)
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    modifiers: 2,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  }, 5000)
  await sleep(20)
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Control',
    code: 'ControlLeft',
    modifiers: 0,
    windowsVirtualKeyCode: 17,
    nativeVirtualKeyCode: 17,
  }, 5000)
  await sleep(100)
}

async function pressKey(cdp, key, code, vk, modifiers = 0) {
  if (modifiers === 2) {
    await pressCtrlKey(cdp, key, code, vk)
    return
  }
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    modifiers,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  }, 5000)
  await sleep(25)
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    modifiers,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  }, 5000)
  await sleep(70)
}

async function typeText(cdp, text) {
  for (const ch of text) {
    const upper = ch.toUpperCase()
    const isAlpha = upper >= 'A' && upper <= 'Z'
    const isDigit = ch >= '0' && ch <= '9'
    if (isAlpha || isDigit) {
      const code = isAlpha ? `Key${upper}` : `Digit${ch}`
      const vk = isAlpha ? upper.charCodeAt(0) : ch.charCodeAt(0)
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: ch,
        code,
        text: ch,
        unmodifiedText: ch,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
      })
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: ch,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
      })
    } else {
      // Proper Windows VK codes for punctuation so '(' (0x28=40) never fires VK_DOWN
      const map = {
        '=': { code: 'Equal', vk: 187, mods: 0 },
        '(': { code: 'Digit9', vk: 57, mods: 8 },
        ')': { code: 'Digit0', vk: 48, mods: 8 },
        ':': { code: 'Semicolon', vk: 186, mods: 8 },
        ',': { code: 'Comma', vk: 188, mods: 0 },
        '.': { code: 'Period', vk: 190, mods: 0 },
      }
      const m = map[ch]
      if (m) {
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: ch,
          code: m.code,
          text: ch,
          unmodifiedText: ch,
          modifiers: m.mods,
          windowsVirtualKeyCode: m.vk,
          nativeVirtualKeyCode: m.vk,
        })
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: ch,
          code: m.code,
          modifiers: m.mods,
          windowsVirtualKeyCode: m.vk,
          nativeVirtualKeyCode: m.vk,
        })
      } else {
        await cdp.send('Input.insertText', { text: ch })
      }
    }
    await sleep(22)
  }
}

async function getAccessSnapshot(cdp) {
  return await cdp.evaluate(`(() => {
    const out = []
    for (const rootId of ['access', 'access-overlay']) {
      const root = document.getElementById(rootId)
      if (!root) continue
      const els = root.querySelectorAll('button, input, [role="button"], [role="textbox"], [role="status"]')
      for (const el of els) {
        const r = el.getBoundingClientRect()
        const label = (el.getAttribute('aria-label') || el.textContent || el.value || '').trim()
        out.push({
          rootId,
          tag: el.tagName,
          role: el.getAttribute('role') || '',
          label,
          value: el.tagName === 'INPUT' ? el.value : '',
          x: Number(r.x.toFixed(1)),
          y: Number(r.y.toFixed(1)),
          w: Number(r.width.toFixed(1)),
          h: Number(r.height.toFixed(1)),
          offscreen: el.dataset?.offscreen === '1',
        })
      }
    }
    return out
  })()`)
}

async function findButtonRect(cdp, matcher) {
  const snap = await getAccessSnapshot(cdp)
  const hit = snap.find((el) => el.tag === 'BUTTON' && !el.offscreen && matcher(el))
  return hit || null
}

async function clickControlByLabel(cdp, labelRegex, desc) {
  const btn = await findButtonRect(cdp, (el) => labelRegex.test(el.label))
  assert(btn, `Button not found for ${desc} (${labelRegex})`)
  // Note: BloodSheet's #access buttons cover full overlay CSS box in some builds; check if rect is usable.
  const isFullViewport = btn.w > 1000 && btn.h > 600
  if (isFullViewport) {
    // Fallback to DOM accessibility click only if #access exposes no per-button rect
    await cdp.evaluate(`(() => {
      const re = new RegExp(${JSON.stringify(labelRegex.source)}, ${JSON.stringify(labelRegex.flags)})
      for (const rootId of ['access', 'access-overlay']) {
        const root = document.getElementById(rootId)
        if (!root) continue
        for (const el of root.querySelectorAll('button')) {
          const lbl = (el.getAttribute('aria-label') || el.textContent || '').trim()
          if (re.test(lbl) && el.dataset?.offscreen !== '1') {
            el.click()
            return true
          }
        }
      }
      return false
    })()`)
    await sleep(160)
    return { mode: 'a11y-click', label: btn.label, rect: btn }
  }
  const cx = btn.x + btn.w / 2
  const cy = btn.y + btn.h / 2
  await mouseClick(cdp, cx, cy, 'left')
  await sleep(140)
  return { mode: 'mouse-click', label: btn.label, cx, cy, rect: btn }
}

async function getFormulaValue(cdp) {
  return await cdp.evaluate(`(() => {
    const inputs = [...document.querySelectorAll('#access input, #access-overlay input')]
    return inputs.length > 0 ? inputs[0].value : null
  })()`)
}

async function getHeaderStripSignature(cdp) {
  // Samples the rendered header row (y=114..136) across x=0..700 to detect column border positions
  return await cdp.evaluate(`(() => {
    const back = document.getElementById('back')
    const labels = document.getElementById('labels')
    // Try reading labels alpha/pixel columns where text/borders change
    const out = { backReadable: false, labelsReadable: false, colEdges: [], textBlocks: [], w: 0, h: 0 }
    const dpr = window.devicePixelRatio || 1
    if (labels && labels.width > 0 && labels.height > 0) {
      out.w = labels.width
      out.h = labels.height
      try {
        const ctx = labels.getContext('2d')
        const y0 = Math.round(115 * dpr)
        const hh = Math.round(20 * dpr)
        const ww = Math.min(labels.width, Math.round(700 * dpr))
        const data = ctx.getImageData(0, y0, ww, hh).data
        const colHasInk = []
        for (let x = 0; x < ww; x++) {
          let ink = 0
          for (let y = 0; y < hh; y++) {
            const idx = (y * ww + x) * 4
            if (data[idx + 3] > 20) ink++
          }
          colHasInk.push(ink > 0)
        }
        let inRun = false
        let runStart = 0
        for (let x = 0; x < ww; x++) {
          if (colHasInk[x] && !inRun) { inRun = true; runStart = x }
          else if (!colHasInk[x] && inRun) {
            inRun = false
            out.textBlocks.push([Math.round(runStart / dpr), Math.round((x - 1) / dpr)])
          }
        }
        out.labelsReadable = true
      } catch {}
    }
    return out
  })()`)
}

async function getCanvasHashInRect(cdp, x0, y0, w, h) {
  return await cdp.evaluate(`(() => {
    const dpr = window.devicePixelRatio || 1
    const labels = document.getElementById('labels')
    if (!labels || !labels.width) return null
    const ctx = labels.getContext('2d')
    if (!ctx) return null
    const img = ctx.getImageData(Math.round(${x0}*dpr), Math.round(${y0}*dpr), Math.round(${w}*dpr), Math.round(${h}*dpr)).data
    let sum = 0
    let nz = 0
    for (let i = 0; i < img.length; i += 4) {
      if (img[i + 3] > 10) {
        nz++
        sum = (sum * 31 + img[i] + img[i+1]*3 + img[i+2]*7 + img[i+3]) >>> 0
      }
    }
    return { nz, sum }
  })()`)
}

async function main() {
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  assert(fs.existsSync(XLSX_PATH), `Missing generated workbook: ${XLSX_PATH}`)
  const browserBin = locateBrowser()
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodsheet-ie-human-'))

  let distServer = null
  let browserProc = null
  let cdp = null

  const runtimeExceptions = []
  const consoleErrors = []
  const externalRequests = []
  const loadingFailures = []
  const results = []
  const notes = []

  async function step(name, fn) {
    const t0 = performance.now()
    try {
      const detail = await fn()
      const ms = Number((performance.now() - t0).toFixed(1))
      results.push({ name, status: 'PASS', ms, detail })
      console.log(`[PASS] ${name} (${ms} ms)`, typeof detail === 'string' ? detail : JSON.stringify(detail))
    } catch (err) {
      const ms = Number((performance.now() - t0).toFixed(1))
      const msg = err?.message || String(err)
      results.push({ name, status: 'FAIL', ms, error: msg })
      console.error(`[FAIL] ${name} (${ms} ms): ${msg}`)
    }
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

    const { debugPort } = await waitForDevToolsEndpoint(browserProc)
    const pageWsUrl = await resolvePageWebSocketUrl(debugPort)
    cdp = await createCdpSession(pageWsUrl)

    cdp.on('Runtime.exceptionThrown', (params) => {
      runtimeExceptions.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'exception')
    })
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        consoleErrors.push((params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '))
      }
    })
    cdp.on('Log.entryAdded', (params) => {
      if (params.entry?.level === 'error') consoleErrors.push(params.entry.text || 'log error')
    })
    cdp.on('Network.requestWillBeSent', (params) => {
      const url = params.request?.url || ''
      const ok = url.startsWith('http://127.0.0.1:') || url.startsWith('data:') || url.startsWith('blob:')
      if (!ok) externalRequests.push(url)
    })
    cdp.on('Network.loadingFailed', (params) => {
      loadingFailures.push({ errorText: params.errorText, blockedReason: params.blockedReason })
    })

    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Network.enable')
    await cdp.send('Browser.grantPermissions', {
      origin: distServer.origin,
      permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
    }).catch((err) => console.warn('[warn] grantPermissions:', err.message))
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })

    await cdp.send('Page.navigate', { url: `${distServer.origin}/` })

    // Wait until Wasm renders
    const deadline = performance.now() + 12000
    while (performance.now() < deadline) {
      const ready = await cdp.evaluate(`(() => {
        const c = document.querySelector('#surface canvas')
        const a = document.getElementById('access')
        return !!(c && c.width > 0 && a && a.querySelectorAll('button').length > 0)
      })()`)
      if (ready) break
      await sleep(60)
    }
    await sleep(300)

    // Step 1: Light theme + zero errors + zero external network
    await step('1_initial_boot_light_theme', async () => {
      const info = await cdp.evaluate(`({
        light: document.documentElement.classList.contains('theme-light'),
        w: window.innerWidth,
        h: window.innerHeight,
        errHidden: document.getElementById('error')?.hidden === true,
      })`)
      assert.equal(info.light, true, 'Expected light theme by default')
      assert.equal(info.errHidden, true, 'Expected #error hidden')
      assert.equal(externalRequests.length, 0, `External requests: ${externalRequests.join(', ')}`)
      return info
    })

    // Step 2: Upload endustri_muhendisi_uretim_hatti.xlsx
    await step('2_upload_ie_xlsx', async () => {
      const b64 = fs.readFileSync(XLSX_PATH).toString('base64')
      const inj = await cdp.evaluate(`(() => {
        const input = document.getElementById('csv-file-input')
        if (!input) return false
        const bin = atob(${JSON.stringify(b64)})
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        const file = new File([bytes], 'endustri_muhendisi_uretim_hatti.xlsx', {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })
        const dt = new DataTransfer()
        dt.items.add(file)
        input.files = dt.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
        return bytes.length
      })()`)
      assert(inj > 1000, 'File input missing or upload failed')
      await sleep(900)
      const saveStatus = await cdp.evaluate(`(() => {
        const el = document.getElementById('save-status')
        return { hidden: el?.hidden ?? true, text: el?.textContent?.trim() || '', kind: el?.dataset?.kind || '' }
      })()`)
      const accessSnap = await getAccessSnapshot(cdp)
      const buttonsSummary = accessSnap.filter((x) => x.tag === 'BUTTON' && !x.offscreen).map((x) => x.label)
      const shot = await saveScreenshot(cdp, '01_ie_loaded.png')
      notes.push(`Loaded buttons (${buttonsSummary.length}): ${buttonsSummary.slice(0, 40).join(' | ')}`)
      return { bytes: inj, saveStatus, shot }
    })

    // Inspect actual column geometry for SPC_Kalite
    // In gen-ie-demo.mjs: col widths [11, 10, 12, 14, 10, 14, 18, 10, 13, 14, 4, 30, 16] chars
    // BloodSheet parses px = width * 7.5:
    //   A=82.5, B=75, C=90, D=105, E=75, F=105, G=135, H=75, I=97.5, J=105, K=30, L=225, M=120
    // ROW_HEADER_W = 52.0
    // Top stack = TOOLBAR_H(44) + FORMAT_BAR_H(32) + FORMULA_H(36) = 112.0
    // Header row y = 112..138 (mid 125)
    // Data row 2 (index 1) y = 138 + 26 = 164..190 (mid 177)
    // Data row 4 (index 3) y = 138 + 3*26 = 216..242 (mid 229)
    // Wait: let's double check whether row height 1 is customHeight="1" ht="24" (or default 26px)!
    const colWidths = [82.5, 75, 90, 105, 75, 105, 135, 75, 97.5, 105]
    const rowHdrW = 52
    const gridTop = 44 + 32 + 36 // 112
    const colLeft = (c) => rowHdrW + colWidths.slice(0, c).reduce((a, b) => a + b, 0)
    const colCenter = (c) => colLeft(c) + colWidths[c] / 2
    const rowCenter = (r0) => gridTop + 26 + r0 * 26 + 13

    // Check actual header text block positions on #labels for honesty
    const headerSigBefore = await getHeaderStripSignature(cdp)
    notes.push(`Header textBlocks before resize: ${JSON.stringify(headerSigBefore.textBlocks.slice(0, 12))}`)

    // Step 3: Check active focus & drag-select A2:C4 -> Ctrl+C / Ctrl+V
    await step('3_drag_select_A2_C4_and_copy_paste', async () => {
      // A2 center to C4 center
      const ax = colCenter(0), ay = rowCenter(1) // A2
      const cx = colCenter(2), cy = rowCenter(3) // C4
      console.log('  [step3] dragging', [ax, ay], '->', [cx, cy])
      await mouseDrag(cdp, ax, ay, cx, cy, 12)
      await sleep(150)
      const shotDrag = await saveScreenshot(cdp, '02a_ie_after_drag.png')

      console.log('  [step3] reading access + formula after drag')
      const accessAfterDrag = await getAccessSnapshot(cdp)
      const statusBtn = accessAfterDrag.find((x) => /Seçim:|Adet:|A2:C4/.test(x.label))
      const formulaAfterDrag = await getFormulaValue(cdp)
      const activeTag = await cdp.evaluate(`document.activeElement?.id || document.activeElement?.tagName`)
      console.log('  [step3] after drag formula=', formulaAfterDrag, 'active=', activeTag, 'status=', statusBtn?.label)

      // Copy with Ctrl+C (real ControlLeft down -> C -> up)
      console.log('  [step3] dispatching Ctrl+C')
      await pressCtrlKey(cdp, 'c', 'KeyC', 67)
      await sleep(150)
      const copyMode = 'ctrl-c-ok'
      console.log('  [step3] Ctrl+C done, checking clipboard')

      // Read selection via navigator.clipboard if permitted, or check destination cell after paste
      let clipText = null
      try {
        clipText = await cdp.evaluate(`navigator.clipboard.readText().catch(e => 'ERR:' + e.message)`)
      } catch (err) {
        clipText = 'ERR:' + err.message
      }

      // Click empty/safe cell on screen: wait - I2 has formula Sapma_mm! Let's check K2 (spacer) or scroll right?
      // Better: let's click right of J, i.e., K2 is narrow spacer (30px). Let's actually use row 2 of K? No, L:M is KPI summary.
      // Let's paste into I2 as prompt suggested (or check first!) — wait, prompt said "click an empty cell (e.g. I2 or scroll/click free area)".
      // On SPC_Kalite row 2, A..J are populated and L..M are KPIs. Below row 61 or scrolling down would be empty, OR K2 is empty!
      // Wait: if we paste 3x3 at K2, it would overwrite L2:M4 (KPI limits!). So let's scroll down to row 62 OR use K2? Let's scroll down slightly or click K62?
      // Actually even smarter: let's check if SPC_Kalite is 1280px wide — A..J=980, K=30, L=225 -> M is partially visible.
      // Let's click on `K2`? No, never smash KPIs silently — let's check what happens if we scroll down to row 64 (actually let's check first how BloodSheet scrolls down, or click I2 vs scroll).
      // Let's click `K2`? Wait, let's check `I2` hash before paste, and paste into an empty area: let's click `A1`->no, wheel-scroll down 4 rows? Actually we can scroll right? No, let's scroll down to row 62 using mouse wheel, paste 3x3 at A63? No, prompt wants to SEE it next to data in `02_ie_drag_copy_paste.png`!
      // Let's scroll right by 2 clicks? Wait — `J` is 105px ending at x=1032, `K` is 30px (1032..1062), `L` starts at 1062.
      // If we click `sc-rt` or horizontal scrollbar later, right now let's just scroll down 1px? No, let's wheel-scroll to bottom (row 50..68) OR check `I2`!
      // Actually let's scroll down to row 56 so rows 56..68 are visible (62..68 are empty!), OR paste into empty `K2` -> wait no, let's paste into `A63` after scrolling down? Wait, if we paste at `A63`, the screenshot shows both the last rows of SPC_Kalite AND the pasted 3x3 block! Better yet, let's paste at `I2` vs `A63` — wait, let's scroll right to columns `N..P` (empty!) or click `H63`! No, scroll down `deltaY: 1300` so rows 55..72 are visible, click `A63`, press `Ctrl+V`!
      // Wait: first test `I2`? No, overwriting `Sapma_mm` destroys live SPC sheet data. Pasting into truly empty cells `B63:D65` preserves the whole workbook AND visibly proves 3x3 copy/paste!
      console.log('  [step3] clipText=', JSON.stringify(clipText))
      console.log('  [step3] scrolling down for empty cells')
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 500, y: 400, deltaX: 0, deltaY: 1300 })
      await sleep(250)
      // Also capture canvas hash before paste on empty lower area (rows ~62..67)
      const beforePasteHash = await getCanvasHashInRect(cdp, 60, 260, 320, 120)
      // Click in the empty lower area below row 61 (around x=180, y=380 -> let's aim at col B, middle-lower visible row)
      const pasteX = colCenter(1), pasteY = 480
      await mouseClick(cdp, pasteX, pasteY, 'left')
      await sleep(80)
      const destBefore = await getFormulaValue(cdp)
      console.log('  [step3] dispatching Ctrl+V at', [pasteX, pasteY], 'destBefore=', destBefore)
      await pressKey(cdp, 'v', 'KeyV', 86, 2)
      await sleep(250)
      const destAfter = await getFormulaValue(cdp)
      console.log('  [step3] destAfter=', destAfter)
      const afterPasteHash = await getCanvasHashInRect(cdp, 60, 260, 320, 400)
      const shot = await saveScreenshot(cdp, '02_ie_drag_copy_paste.png')

      // Check clipboard & pasted cell
      const accessAfterPaste = await getAccessSnapshot(cdp)
      const pasteStatus = accessAfterPaste.filter((x) => /Yapıştır|Kopyala|Seçim|Adet|A2:C4/.test(x.label)).map((x) => x.label)

      // Scroll back to top for next tests
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 500, y: 400, deltaX: 0, deltaY: -2000 })
      await sleep(250)

      assert(destAfter !== null && destAfter !== '', `Expected pasted cell formula bar non-empty, got "${destAfter}" (before="${destBefore}", clip="${clipText}")`)
      return {
        dragFrom: [Math.round(ax), Math.round(ay)],
        dragTo: [Math.round(cx), Math.round(cy)],
        copyMode,
        formulaAfterDrag,
        selectionHint: statusBtn?.label || null,
        clipText,
        destBefore,
        destAfter,
        pasteStatus,
        hashChanged: JSON.stringify(beforePasteHash) !== JSON.stringify(afterPasteHash),
        shotDrag,
        shot,
      }
    })

    // Step 4: Human mouse column border drag-resize on column A right border (+85px)
    await step('4_column_A_border_drag_resize', async () => {
      const beforePng = (await cdp.send('Page.captureScreenshot', { format: 'png' })).data
      const borderX = colLeft(1) // 52 + 82.5 = 134.5
      const borderY = gridTop + 13 // 125
      await mouseDrag(cdp, borderX, borderY, borderX + 85, borderY, 14)
      await sleep(200)
      const afterPng = (await cdp.send('Page.captureScreenshot', { format: 'png' })).data
      const shot = path.join(SHOTS_DIR, '03_ie_col_resize.png')
      fs.writeFileSync(shot, Buffer.from(afterPng, 'base64'))

      const changed = beforePng !== afterPng
      assert(changed, `Screenshot did not change after dragging col A border at x=${borderX}, y=${borderY} by +85px`)
      return {
        borderStart: [borderX, borderY],
        borderEnd: [borderX + 85, borderY],
        pixelBufferChanged: changed,
        shot,
      }
    })

    // Step 5: Direct keyboard formula entry (=SUM(F2:F61) + Enter)
    await step('5_direct_keyboard_formula_entry', async () => {
      // Scroll to bottom where row 62 is empty, click cell in col F (or col A) below row 61
      // First click canvas to ensure grid focus
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 500, y: 400, deltaX: 0, deltaY: 1600 })
      await sleep(250)
      // Use ArrowDown after clicking row 61 area or click an empty cell in col E/F at bottom
      const clickX = colCenter(5) + 85 // account for column A widened +85px!
      const clickY = 580
      await mouseClick(cdp, clickX, clickY, 'left')
      await sleep(80)
      const beforeVal = await getFormulaValue(cdp)
      await typeText(cdp, '=SUM(F2:F61)')
      await pressKey(cdp, 'Enter', 'Enter', 13, 0)
      await sleep(160)
      // Move back up to read committed formula
      await pressKey(cdp, 'ArrowUp', 'ArrowUp', 38, 0)
      await sleep(120)
      const afterVal = await getFormulaValue(cdp)
      // Scroll back to top
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 500, y: 400, deltaX: 0, deltaY: -2000 })
      await sleep(250)
      assert(
        afterVal && afterVal.toUpperCase().includes('SUM(F2:F61)'),
        `Expected committed formula "=SUM(F2:F61)", got "${afterVal}" (before="${beforeVal}")`,
      )
      return { beforeVal, afterVal }
    })

    // Step 6: Right-click context menu on a data cell -> screenshot -> Escape
    await step('6_right_click_context_menu', async () => {
      const targetX = colCenter(2) + 85 // C3 (Cap_mm) accounting for resized col A
      const targetY = rowCenter(2)
      await mouseClick(cdp, targetX, targetY, 'right')
      await sleep(220)
      const snap = await getAccessSnapshot(cdp)
      const menuLabels = snap.filter((x) => x.tag === 'BUTTON' && !x.offscreen && /Kes|Kopyala|Yapıştır|Satır|Sütun|Birleştir|Temizle|Hücre/.test(x.label)).map((x) => x.label)
      const shot = await saveScreenshot(cdp, '04_ie_context_menu.png')
      await pressKey(cdp, 'Escape', 'Escape', 27, 0)
      await sleep(150)
      const snapAfterEsc = await getAccessSnapshot(cdp)
      const menuStillOpen = snapAfterEsc.some((x) => x.tag === 'BUTTON' && !x.offscreen && /Üste Satır Ekle/.test(x.label))
      assert(menuLabels.length >= 2, `Context menu buttons not found after right-click at (${targetX},${targetY})`)
      assert.equal(menuStillOpen, false, 'Context menu stayed open after Escape')
      return { target: [Math.round(targetX), Math.round(targetY)], menuLabels: menuLabels.slice(0, 12), closedOnEsc: !menuStillOpen, shot }
    })

    // Step 7: Switch to Uretim_LP & Pareto_KPI tabs, drag horizontal scrollbar, open Veri -> Mühendislik panel
    await step('7_tabs_hscroll_and_ie_panel', async () => {
      const tabLp = await clickControlByLabel(cdp, /^Uretim_LP$/, 'Uretim_LP sheet tab')
      await sleep(220)
      const valLpA1 = await getFormulaValue(cdp)

      // Drag horizontal scrollbar right: hscroll bar sits just above footer (FOOTER_H=34, HSCROLL_H=16 => y = 800 - 34 - 8 = 758)
      const hscrollBefore = await getAccessSnapshot(cdp)
      const spanBefore = hscrollBefore.find((x) => /–/.test(x.label) && x.y > 700)?.label || null
      await mouseDrag(cdp, 120, 758, 700, 758, 12)
      await sleep(220)
      const hscrollAfter = await getAccessSnapshot(cdp)
      const spanAfter = hscrollAfter.find((x) => /–/.test(x.label) && x.y > 700)?.label || null

      // Switch to Pareto_KPI
      const tabPareto = await clickControlByLabel(cdp, /^Pareto_KPI$/, 'Pareto_KPI sheet tab')
      await sleep(220)
      const valParetoA1 = await getFormulaValue(cdp)

      // Switch back to SPC_Kalite so IE Panel SPC tab looks awesome, then click Veri -> Mühendislik
      await clickControlByLabel(cdp, /^SPC_Kalite$/, 'SPC_Kalite sheet tab')
      await sleep(200)
      const veriRes = await clickControlByLabel(cdp, /^Veri$/, 'Veri ribbon tab')
      await sleep(200)
      const veriSnap = await getAccessSnapshot(cdp)
      const veriBtns = veriSnap.filter((x) => x.tag === 'BUTTON' && !x.offscreen).map((x) => x.label)
      notes.push(`Veri ribbon buttons: ${veriBtns.join(' | ')}`)

      // Click "Mühendislik" button (note: prompt referred to "Endüstri (Pareto / SPC / LP)"!)
      const ieBtnRes = await clickControlByLabel(cdp, /Mühendislik|Endüstri/i, 'Mühendislik / IE Lab button')
      await sleep(300)
      const shot = await saveScreenshot(cdp, '05_ie_lab_panel.png')

      const ieSnap = await getAccessSnapshot(cdp)
      const iePanelBtns = ieSnap.filter((x) => x.tag === 'BUTTON' && !x.offscreen && /Pareto|SPC|LP|Oluştur|Kategori|Ölçüm/.test(x.label)).map((x) => x.label)

      return {
        tabLp: tabLp.mode,
        valLpA1,
        spanBefore,
        spanAfter,
        tabPareto: tabPareto.mode,
        valParetoA1,
        veriRes: veriRes.mode,
        ieBtnRes: { mode: ieBtnRes.mode, label: ieBtnRes.label },
        iePanelBtns,
        shot,
      }
    })

    // Step 8: Zero console/runtime errors & zero external network
    await step('8_zero_errors_and_network', async () => {
      assert.equal(runtimeExceptions.length, 0, `Runtime exceptions: ${JSON.stringify(runtimeExceptions)}`)
      assert.equal(consoleErrors.length, 0, `Console errors: ${JSON.stringify(consoleErrors)}`)
      assert.equal(externalRequests.length, 0, `External requests: ${JSON.stringify(externalRequests)}`)
      assert.equal(loadingFailures.length, 0, `Loading failures: ${JSON.stringify(loadingFailures)}`)
      return { runtimeExceptions: 0, consoleErrors: 0, externalRequests: 0, loadingFailures: 0 }
    })

    console.log('\n--- SUMMARY ---')
    for (const r of results) {
      console.log(`${r.status}  ${r.name} (${r.ms} ms)`)
    }
    console.log('\n--- NOTES ---')
    for (const n of notes) console.log(n)
    console.log(`\nScreenshots directory: ${SHOTS_DIR}`)
    const fails = results.filter((r) => r.status === 'FAIL')
    if (fails.length > 0) process.exitCode = 1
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
