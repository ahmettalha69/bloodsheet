// Shared zero-dependency headless Chromium/Edge CDP harness for BloodSheet E2E & human UI tests.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

export const MIME_TYPES = Object.freeze({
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

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function locateBrowser() {
  const candidates = []
  if (process.env.BROWSER_BIN) candidates.push(process.env.BROWSER_BIN)

  if (process.platform === 'win32') {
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
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    )
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    )
  }

  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin
  }
  throw new Error(
    `No Chromium-based browser (Chrome, Edge, or Chromium) was found. Set BROWSER_BIN or install Chrome.\nChecked:\n  ${candidates.join('\n  ')}`,
  )
}

export function httpJsonRequest(port, reqPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, timeout: 3000 }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch (err) {
          reject(err)
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error(`Timeout calling ${method} ${reqPath}`)))
    req.on('error', reject)
    req.end()
  })
}

export async function startDistServer(distDir) {
  const indexHtml = path.join(distDir, 'index.html')
  const surfaceWasm = path.join(distDir, 'surface.wasm')
  if (!fs.existsSync(indexHtml) || !fs.existsSync(surfaceWasm)) {
    throw new Error(`Missing dist build artifacts (${indexHtml} / ${surfaceWasm}). Run scripts/build-web.ps1 first.`)
  }
  const distResolved = path.resolve(distDir)
  const sockets = new Set()
  const served = []

  const server = http.createServer((req, res) => {
    let urlObj
    try {
      urlObj = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Bad Request')
      return
    }
    const reqPathname = decodeURIComponent(urlObj.pathname === '/' ? '/index.html' : urlObj.pathname)
    const rel = reqPathname.replace(/^[/\\]+/, '')
    const fullPath = path.resolve(distResolved, rel)
    const insideDist = fullPath === distResolved || fullPath.startsWith(distResolved + path.sep)

    if (!insideDist || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      served.push({ url: req.url, status: 404, bytes: 0 })
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end('Not Found')
      return
    }
    const ext = path.extname(fullPath).toLowerCase()
    const body = fs.readFileSync(fullPath)
    served.push({ url: req.url, status: 200, bytes: body.length })
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    })
    res.end(body)
  })

  server.on('connection', sock => {
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0

  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    url: `http://127.0.0.1:${port}/`,
    served,
    async close() {
      for (const s of sockets) s.destroy()
      await new Promise(resolve => server.close(() => resolve()))
    },
  }
}

export async function waitForDevToolsEndpoint(portOrProc, browserProcOrTimeout = null, timeoutMs = 15000) {
  if (portOrProc && typeof portOrProc === 'object' && portOrProc.stderr) {
    const proc = portOrProc
    const limitMs = typeof browserProcOrTimeout === 'number' ? browserProcOrTimeout : timeoutMs
    return await new Promise((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`Timed out waiting for DevTools stderr banner (${limitMs}ms). Output: ${buf.slice(-400)}`))
      }, limitMs)
      const onData = chunk => {
        buf += chunk.toString('utf8')
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
        if (m) {
          cleanup()
          const wsUrl = m[1]
          const portMatch = wsUrl.match(/:(\d+)\//)
          resolve({ wsUrl, debugPort: portMatch ? Number(portMatch[1]) : 0 })
        }
      }
      const onExit = code => {
        cleanup()
        reject(new Error(`Headless browser exited prematurely with code ${code}. Output: ${buf.slice(-400)}`))
      }
      const cleanup = () => {
        clearTimeout(timer)
        proc.stderr?.off('data', onData)
        proc.off('exit', onExit)
      }
      proc.stderr.on('data', onData)
      proc.once('exit', onExit)
    })
  }
  const port = portOrProc
  const browserProc = typeof browserProcOrTimeout === 'object' ? browserProcOrTimeout : null
  const limitMs = typeof browserProcOrTimeout === 'number' ? browserProcOrTimeout : timeoutMs
  const deadline = Date.now() + limitMs
  while (Date.now() < deadline) {
    if (browserProc && browserProc.exitCode !== null) {
      throw new Error(`Headless browser exited prematurely with code ${browserProc.exitCode}`)
    }
    try {
      const ver = await httpJsonRequest(port, '/json/version')
      if (ver && ver.webSocketDebuggerUrl) return ver
    } catch {}
    await sleep(120)
  }
  throw new Error(`Timed out waiting for CDP endpoint on port ${port}`)
}

export async function resolvePageWebSocketUrl(port, targetUrl, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const list = await httpJsonRequest(port, '/json/list')
      if (Array.isArray(list)) {
        const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl && (!targetUrl || String(t.url).startsWith(targetUrl)))
          || list.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page) return page.webSocketDebuggerUrl
      }
    } catch {}
    await sleep(120)
  }
  const created = await httpJsonRequest(port, `/json/new?${encodeURIComponent(targetUrl || 'about:blank')}`, 'PUT')
  if (created?.webSocketDebuggerUrl) return created.webSocketDebuggerUrl
  throw new Error('Could not obtain CDP page WebSocket URL')
}

export async function createCdpSession(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timeout connecting WebSocket ${wsUrl}`)), 10000)
    ws.addEventListener('open', () => { clearTimeout(t); resolve() }, { once: true })
    ws.addEventListener('error', err => { clearTimeout(t); reject(err?.error || new Error('CDP WebSocket error')) }, { once: true })
  })

  let nextId = 1
  const pending = new Map()
  const listeners = new Map()

  ws.addEventListener('message', ev => {
    let msg
    try { msg = JSON.parse(String(ev.data)) } catch { return }
    if (msg.id !== undefined) {
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) {
        entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message} (${msg.error.code})`))
      } else {
        entry.resolve(msg.result)
      }
    } else if (msg.method) {
      const list = listeners.get(msg.method)
      if (list) for (const fn of list) fn(msg.params)
    }
  })

  ws.addEventListener('close', () => {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error(`CDP socket closed during ${entry.method}`))
    }
    pending.clear()
  })

  return {
    send(method, params = {}, timeoutMs = 20000) {
      const id = nextId++
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`CDP timeout (${timeoutMs}ms): ${method}`))
        }, timeoutMs)
        pending.set(id, { resolve, reject, method, timer })
        ws.send(JSON.stringify({ id, method, params }))
      })
    },
    on(eventName, fn) {
      let list = listeners.get(eventName)
      if (!list) {
        list = []
        listeners.set(eventName, list)
      }
      list.push(fn)
    },
    async evaluate(expression, awaitPromise = true) {
      const res = await this.send('Runtime.evaluate', {
        expression,
        awaitPromise,
        returnByValue: true,
      })
      if (res.exceptionDetails) {
        const d = res.exceptionDetails
        throw new Error(`Page JS error: ${d.exception?.description || d.text || JSON.stringify(d)}`)
      }
      return res.result ? res.result.value : undefined
    },
    async close() {
      try { ws.close() } catch {}
    },
  }
}

export function terminateBrowserProcess(proc) {
  if (!proc || proc.exitCode !== null) return
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      proc.kill('SIGKILL')
    }
  } catch {}
}

/**
 * Launches BloodSheet from `distDir` in headless Chrome/Edge with full network,
 * console, and page-error monitoring.
 */
export async function launchBloodSheetBrowser(distDir, opts = {}) {
  const width = opts.width ?? 1280
  const height = opts.height ?? 800
  const browserBin = locateBrowser()
  const server = await startDistServer(distDir)
  const debugPort = 20000 + Math.floor(Math.random() * 25000)
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), opts.profilePrefix || 'bloodsheet-cdp-'))

  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--no-first-run',
    '--no-default-browser-check',
    `--window-size=${width},${height}`,
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    server.url,
  ]

  const browserProc = spawn(browserBin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let cdp = null
  const consoleErrors = []
  const pageErrors = []
  const externalRequests = []

  const stop = async () => {
    if (cdp) await cdp.close()
    terminateBrowserProcess(browserProc)
    await server.close()
    for (let i = 0; i < 6; i++) {
      try { fs.rmSync(profileDir, { recursive: true, force: true }); break } catch { await sleep(150) }
    }
  }

  try {
    await waitForDevToolsEndpoint(debugPort, browserProc)
    const wsUrl = await resolvePageWebSocketUrl(debugPort, server.origin)
    cdp = await createCdpSession(wsUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.enable')
    await cdp.send('DOM.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })

    cdp.on('Runtime.consoleAPICalled', p => {
      if (p.type === 'error') {
        consoleErrors.push((p.args || []).map(a => a.value ?? a.description ?? '').join(' '))
      }
    })
    cdp.on('Runtime.exceptionThrown', p => {
      pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception')
    })
    cdp.on('Network.requestWillBeSent', p => {
      const u = p.request?.url || ''
      if (u && !u.startsWith(server.origin) && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:')) {
        externalRequests.push(u)
      }
    })

    // Wait for BloodSheet Wasm + canvas + accessibility tree to mount cleanly
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const ready = await cdp.evaluate(`(() => {
        const access = document.getElementById('access');
        const back = document.getElementById('back');
        return !!access && access.querySelectorAll('button, input').length > 10 && !!back && back.width > 0;
      })()`)
      if (ready) break
      await sleep(100)
    }
    await sleep(200)

    return { cdp, server, consoleErrors, pageErrors, externalRequests, stop }
  } catch (err) {
    await stop()
    throw err
  }
}

// --- Human-like CDP UI Interaction Primitives ---

export async function mouseClick(cdp, x, y, button = 'left', clickCount = 1) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount })
}

export async function mouseDoubleClick(cdp, x, y) {
  await mouseClick(cdp, x, y, 'left', 1)
  await sleep(40)
  await mouseClick(cdp, x, y, 'left', 2)
}

export async function mouseDrag(cdp, x1, y1, x2, y2, steps = 10) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 })
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x1 + (x2 - x1) * t,
      y: y1 + (y2 - y1) * t,
      button: 'left',
      buttons: 1,
    })
    await sleep(15)
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 })
}

export async function pressKey(cdp, key, code, vk, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
}

export async function pressCtrlKey(cdp, key, code, vk) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 2 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: 2 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: 2 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 0 })
}

export async function getAccessSnapshot(cdp) {
  return await cdp.evaluate(`(() => {
    const out = [];
    for (const rootId of ['access', 'access-overlay']) {
      const root = document.getElementById(rootId);
      if (!root) continue;
      for (const el of root.querySelectorAll('button, input, [role]')) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        out.push({
          root: rootId,
          tag: el.tagName.toLowerCase(),
          label: el.getAttribute('aria-label') || el.textContent || '',
          value: 'value' in el ? el.value : '',
          x: r.left,
          y: r.top,
          w: r.width,
          h: r.height,
          cx: r.left + r.width / 2,
          cy: r.top + r.height / 2,
        });
      }
    }
    return out;
  })()`)
}

export async function findControl(cdp, matcher) {
  const list = await getAccessSnapshot(cdp)
  if (matcher instanceof RegExp) return list.find(c => matcher.test(c.label)) || null
  return list.find(c => c.label === matcher || c.label.includes(matcher)) || null
}

export async function clickControl(cdp, matcher, waitMs = 150) {
  const ctrl = await findControl(cdp, matcher)
  assert(ctrl, `UI control not found: ${matcher}`)
  await mouseClick(cdp, ctrl.cx, ctrl.cy)
  await sleep(waitMs)
  return ctrl
}

export async function getFormulaValue(cdp) {
  return await cdp.evaluate(`(() => {
    const inp = document.querySelector('#access input, #access-overlay input');
    return inp ? inp.value : null;
  })()`)
}

export async function importFileViaInput(cdp, filePath, waitMs = 450) {
  const doc = await cdp.send('DOM.getDocument', { depth: 2 })
  const inp = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#csv-file-input' })
  assert(inp.nodeId > 0, '#csv-file-input not found')
  await cdp.send('DOM.setFileInputFiles', { nodeId: inp.nodeId, files: [path.resolve(filePath)] })
  await sleep(waitMs)
}

export async function saveScreenshot(cdp, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'))
  return outPath
}
