import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'

const ROOT_DIR = path.resolve(import.meta.dirname, '..')
const DIST_DIR = path.join(ROOT_DIR, 'dist')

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

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const [entryPath, content] of entries) {
    const nameBuf = Buffer.from(entryPath, 'utf8')
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const compBuf = zlib.deflateRawSync(rawBuf)
    const sum = crc32(rawBuf)

    const localHdr = Buffer.alloc(30)
    localHdr.writeUInt32LE(0x04034b50, 0)
    localHdr.writeUInt16LE(20, 4)
    localHdr.writeUInt16LE(0, 6)
    localHdr.writeUInt16LE(8, 8)
    localHdr.writeUInt16LE(0, 10)
    localHdr.writeUInt16LE(0x0021, 12)
    localHdr.writeUInt32LE(sum, 14)
    localHdr.writeUInt32LE(compBuf.length, 18)
    localHdr.writeUInt32LE(rawBuf.length, 22)
    localHdr.writeUInt16LE(nameBuf.length, 26)
    localHdr.writeUInt16LE(0, 28)

    localParts.push(localHdr, nameBuf, compBuf)

    const centralHdr = Buffer.alloc(46)
    centralHdr.writeUInt32LE(0x02014b50, 0)
    centralHdr.writeUInt16LE(20, 4)
    centralHdr.writeUInt16LE(20, 6)
    centralHdr.writeUInt16LE(0, 8)
    centralHdr.writeUInt16LE(8, 10)
    centralHdr.writeUInt16LE(0, 12)
    centralHdr.writeUInt16LE(0x0021, 14)
    centralHdr.writeUInt32LE(sum, 16)
    centralHdr.writeUInt32LE(compBuf.length, 20)
    centralHdr.writeUInt32LE(rawBuf.length, 24)
    centralHdr.writeUInt16LE(nameBuf.length, 28)
    centralHdr.writeUInt16LE(0, 30)
    centralHdr.writeUInt16LE(0, 32)
    centralHdr.writeUInt16LE(0, 34)
    centralHdr.writeUInt16LE(0, 36)
    centralHdr.writeUInt32LE(0, 38)
    centralHdr.writeUInt32LE(offset, 42)

    centralParts.push(centralHdr, nameBuf)
    offset += localHdr.length + nameBuf.length + compBuf.length
  }

  const cdBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

function buildPivotXlsx() {
  const entries = [
    [
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '</Types>',
    ],
    [
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>',
    ],
    [
      'xl/workbook.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<sheets><sheet name="Rapor" sheetId="1" r:id="rId1"/></sheets>'
      + '</workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '</Relationships>',
    ],
    [
      'xl/worksheets/sheet1.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<sheetData>'
      + '<row r="1"><c r="A1" t="inlineStr"><is><t>Bolge</t></is></c><c r="B1" t="inlineStr"><is><t>Tutar</t></is></c></row>'
      + '<row r="2"><c r="A2" t="inlineStr"><is><t>Marmara</t></is></c><c r="B2"><v>1250</v></c></row>'
      + '</sheetData>'
      + '</worksheet>',
    ],
    [
      'xl/pivotTables/pivotTable1.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="PivotTable1" cacheId="1"/>',
    ],
  ]
  const zipBuf = buildZip(entries)
  assert.equal(zipBuf[0], 0x50)
  assert.equal(zipBuf[1], 0x4b)
  assert.equal(zipBuf[2], 0x03)
  assert.equal(zipBuf[3], 0x04)
  return zipBuf
}

function locateBrowser() {
  const candidates = []
  if (process.env.BROWSER_BIN) {
    candidates.push(process.env.BROWSER_BIN)
  }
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

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function httpJsonRequest(port, reqPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method, timeout: 3000 },
      res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          try {
            const raw = Buffer.concat(chunks).toString('utf8')
            resolve(JSON.parse(raw))
          } catch (err) {
            reject(err)
          }
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error(`Timeout calling ${method} ${reqPath}`)))
    req.on('error', reject)
    req.end()
  })
}

async function startDistServer(distDir) {
  const indexHtml = path.join(distDir, 'index.html')
  const surfaceWasm = path.join(distDir, 'surface.wasm')
  if (!fs.existsSync(indexHtml) || !fs.existsSync(surfaceWasm)) {
    throw new Error(
      `Missing dist build artifacts. Expected both:\n  ${indexHtml}\n  ${surfaceWasm}\nRun scripts/build-web.ps1 first.`,
    )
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
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end('Not Found')
      return
    }

    const ext = path.extname(fullPath).toLowerCase()
    const contentType = MIME_TYPES[ext] || 'application/octet-stream'
    const body = fs.readFileSync(fullPath)
    served.push({ url: req.url, status: 200, bytes: body.length })
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    if (req.method === 'HEAD') res.end()
    else res.end(body)
  })

  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  assert(port > 0, 'Failed to bind ephemeral HTTP server port')

  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    served,
    async close() {
      for (const s of sockets) {
        try { s.destroy() } catch {}
      }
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
      reject(new Error(`Timed out waiting for DevTools WebSocket URL.\nBrowser stderr:\n${stderrText}`))
    }, timeoutMs)

    const onData = chunk => {
      stderrText += chunk.toString('utf8')
      const match = stderrText.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s\r\n]+)/)
      if (match && !settled) {
        settled = true
        clearTimeout(timer)
        child.stderr.off('data', onData)
        resolve({ browserWsUrl: match[1], debugPort: Number(match[2]), stderrText })
      }
    }

    child.stderr.on('data', onData)
    child.once('error', err => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
    child.once('exit', (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`Browser exited early (code=${code}, signal=${signal}).\nStderr:\n${stderrText}`))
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
      const created = await httpJsonRequest(debugPort, '/json/new?about:blank', 'PUT').catch(() => null)
      if (created && created.webSocketDebuggerUrl) return created.webSocketDebuggerUrl
    } catch {}
    await sleep(60)
  }
  throw new Error(`Unable to find a debuggable CDP page target on port ${debugPort}`)
}

async function createCdpSession(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    const onOpen = () => {
      ws.removeEventListener('error', onErr)
      resolve()
    }
    const onErr = ev => {
      ws.removeEventListener('open', onOpen)
      reject(ev?.error || new Error(`Failed to open CDP WebSocket: ${wsUrl}`))
    }
    ws.addEventListener('open', onOpen, { once: true })
    ws.addEventListener('error', onErr, { once: true })
  })

  let seq = 0
  const pending = new Map()
  const listeners = new Map()

  ws.addEventListener('message', ev => {
    const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')
    let msg
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (msg.id !== undefined) {
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) {
        entry.reject(new Error(`CDP ${entry.method} failed (${msg.error.code}): ${msg.error.message}`))
      } else {
        entry.resolve(msg.result)
      }
      return
    }
    if (msg.method) {
      const handlers = listeners.get(msg.method)
      if (handlers) {
        for (const fn of handlers) fn(msg.params || {})
      }
    }
  })

  const rejectAllPending = reason => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(reason)
      pending.delete(id)
    }
  }
  ws.addEventListener('close', () => rejectAllPending(new Error('CDP WebSocket closed')))
  ws.addEventListener('error', () => rejectAllPending(new Error('CDP WebSocket error')))

  return {
    ws,
    on(method, fn) {
      let list = listeners.get(method)
      if (!list) {
        list = []
        listeners.set(method, list)
      }
      list.push(fn)
    },
    send(method, params = {}, timeoutMs = 15000) {
      if (ws.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error(`CDP WebSocket not open for ${method}`))
      }
      const id = ++seq
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`))
        }, timeoutMs)
        pending.set(id, { method, resolve, reject, timer })
        ws.send(JSON.stringify({ id, method, params }))
      })
    },
    async evaluate(expression, awaitPromise = true) {
      const res = await this.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise,
      })
      if (res.exceptionDetails) {
        const desc = res.exceptionDetails.exception?.description
          || res.exceptionDetails.text
          || 'Runtime.evaluate exception'
        throw new Error(`Evaluation threw: ${desc}`)
      }
      return res.result?.value
    },
    close() {
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close()
        }
      } catch {}
    },
  }
}

async function dispatchSpecialKey(cdp, key, code, vk) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  })
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  })
}

async function dispatchCharKey(cdp, ch) {
  const upper = ch.toUpperCase()
  const isAlpha = upper >= 'A' && upper <= 'Z'
  const isDigit = ch >= '0' && ch <= '9'
  const code = isAlpha ? `Key${upper}` : isDigit ? `Digit${ch}` : ''
  const vk = isAlpha ? upper.charCodeAt(0) : isDigit ? ch.charCodeAt(0) : ch.charCodeAt(0)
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
}

async function terminateBrowserProcess(child) {
  if (!child || child.exitCode !== null) return
  try {
    child.kill()
  } catch {}
  const exited = await Promise.race([
    new Promise(resolve => child.once('exit', () => resolve(true))),
    sleep(1200).then(() => false),
  ])
  if (!exited && child.pid) {
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      } catch {}
    } else {
      try {
        child.kill('SIGKILL')
      } catch {}
    }
    await Promise.race([
      new Promise(resolve => child.once('exit', () => resolve(true))),
      sleep(800),
    ])
  }
}

async function main() {
  const tStart = performance.now()
  const timings = {}
  const browserBin = locateBrowser()
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodsheet-e2e-'))

  let distServer = null
  let browserProc = null
  let cdp = null

  const runtimeExceptions = []
  const consoleErrors = []
  const networkRequests = []
  const externalRequests = []
  const loadingFailures = []
  const requestUrlById = new Map()
  const assertionFailures = []

  async function runCheck(name, fn) {
    const t0 = performance.now()
    try {
      const detail = await fn()
      const ms = Number((performance.now() - t0).toFixed(1))
      timings[name] = ms
      console.log(`  [PASS] ${name} (${ms} ms)`, detail !== undefined ? detail : '')
    } catch (err) {
      const ms = Number((performance.now() - t0).toFixed(1))
      timings[name] = ms
      assertionFailures.push({ name, message: err?.message ?? String(err) })
      console.error(`  [FAIL] ${name} (${ms} ms): ${err?.message ?? String(err)}`)
    }
  }

  try {
    const tServer0 = performance.now()
    distServer = await startDistServer(DIST_DIR)
    timings.httpServerBootMs = Number((performance.now() - tServer0).toFixed(1))

    const tLaunch0 = performance.now()
    browserProc = spawn(
      browserBin,
      [
        '--headless=new',
        '--disable-gpu',
        ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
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
    timings.browserLaunchMs = Number((performance.now() - tLaunch0).toFixed(1))

    cdp.on('Runtime.exceptionThrown', params => {
      const details = params.exceptionDetails || {}
      runtimeExceptions.push({
        text: details.text || 'Uncaught exception',
        description: details.exception?.description || '',
        url: details.url || '',
        line: details.lineNumber ?? -1,
        column: details.columnNumber ?? -1,
      })
    })

    cdp.on('Runtime.consoleAPICalled', params => {
      if (params.type === 'error') {
        const msg = (params.args || [])
          .map(a => a.value ?? a.description ?? a.unserializableValue ?? a.type)
          .join(' ')
        consoleErrors.push({ source: 'console.error', message: msg })
      }
    })

    cdp.on('Log.entryAdded', params => {
      const entry = params.entry || {}
      if (entry.level === 'error') {
        consoleErrors.push({
          source: `Log.${entry.source || 'browser'}`,
          message: `${entry.text || ''} ${entry.url ? `(${entry.url})` : ''}`.trim(),
        })
      }
    })

    cdp.on('Network.requestWillBeSent', params => {
      const url = params.request?.url || ''
      if (params.requestId) requestUrlById.set(params.requestId, url)
      networkRequests.push(url)
      const isAllowed = url.startsWith('http://127.0.0.1:')
        || url.startsWith('data:')
        || url.startsWith('blob:')
      if (!isAllowed) {
        externalRequests.push(url)
      }
    })

    cdp.on('Network.loadingFailed', params => {
      loadingFailures.push({
        requestId: params.requestId || '',
        url: requestUrlById.get(params.requestId) || '',
        errorText: params.errorText || 'unknown',
        blockedReason: params.blockedReason || null,
        canceled: !!params.canceled,
      })
    })

    // Enable required CDP domains (Input domain is stateless and has no enable command)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Network.enable')
    await cdp.send('DOM.enable')
    await cdp.send('DOM.getDocument', { depth: 1 })

    const tNav0 = performance.now()
    await cdp.send('Page.navigate', { url: `${distServer.origin}/` })

    // Wait until Wasm surface paints, #surface canvas has non-zero dimensions, and #access is populated
    const readyDeadline = performance.now() + 12000
    let readyState = null
    while (performance.now() < readyDeadline) {
      readyState = await cdp.evaluate(`(() => {
        const surface = document.getElementById('surface')
        const canvas = surface ? surface.querySelector('canvas') : null
        const labels = document.getElementById('labels')
        const access = document.getElementById('access')
        const errEl = document.getElementById('error')
        const controls = access ? access.querySelectorAll('button, input') : []
        let paintedPixels = 0
        if (labels && labels.width > 0 && labels.height > 0) {
          const ctx = labels.getContext('2d')
          if (ctx) {
            const sw = Math.min(320, labels.width)
            const sh = Math.min(180, labels.height)
            const img = ctx.getImageData(0, 0, sw, sh).data
            for (let i = 3; i < img.length; i += 16) {
              if (img[i] > 0) paintedPixels++
            }
          }
        }
        return {
          docReady: document.readyState,
          hasCanvas: !!canvas,
          canvasWidth: canvas ? canvas.width : 0,
          canvasHeight: canvas ? canvas.height : 0,
          controlCount: controls.length,
          paintedPixels,
          errorHidden: errEl ? errEl.hidden : true,
          errorText: errEl ? errEl.textContent : '',
        }
      })()`)

      if (!readyState.errorHidden) break
      if (
        readyState.docReady === 'complete'
        && readyState.hasCanvas
        && readyState.canvasWidth > 0
        && readyState.canvasHeight > 0
        && readyState.controlCount > 0
        && readyState.paintedPixels > 0
      ) {
        break
      }
      await sleep(50)
    }
    // Allow IndexedDB initial restore hook to settle
    await sleep(120)
    timings.wasmPaintReadyMs = Number((performance.now() - tNav0).toFixed(1))

    console.log(`[e2e-browser] Browser: ${browserBin}`)
    console.log(`[e2e-browser] Origin:  ${distServer.origin}/`)

    // 6.1 Light Theme Default
    await runCheck('lightThemeDefault', async () => {
      const themeInfo = await cdp.evaluate(`(() => ({
        hasThemeLight: document.documentElement.classList.contains('theme-light'),
        htmlClass: document.documentElement.className,
        bodyBg: getComputedStyle(document.body).backgroundColor,
      }))()`)
      assert.equal(
        themeInfo.hasThemeLight,
        true,
        `Expected document.documentElement.classList.contains('theme-light') === true, got class="${themeInfo.htmlClass}" (bg=${themeInfo.bodyBg})`,
      )
      return themeInfo
    })

    // 6.2 Canvas Rendered & Error Hidden
    await runCheck('canvasRendered', async () => {
      const snap = await cdp.evaluate(`(() => {
        const surface = document.getElementById('surface')
        const canvas = surface ? surface.querySelector('canvas') : null
        const labels = document.getElementById('labels')
        const access = document.getElementById('access')
        const errEl = document.getElementById('error')
        let nonZeroAlpha = 0
        if (labels && labels.width > 0 && labels.height > 0) {
          const ctx = labels.getContext('2d')
          const data = ctx.getImageData(0, 0, Math.min(320, labels.width), Math.min(180, labels.height)).data
          for (let i = 3; i < data.length; i += 16) {
            if (data[i] > 0) nonZeroAlpha++
          }
        }
        return {
          canvasExists: !!canvas,
          width: canvas ? canvas.width : 0,
          height: canvas ? canvas.height : 0,
          accessButtons: access ? access.querySelectorAll('button').length : 0,
          accessInputs: access ? access.querySelectorAll('input').length : 0,
          nonZeroAlpha,
          errorHidden: errEl?.hidden === true,
          errorText: errEl?.textContent || '',
        }
      })()`)
      assert.equal(snap.canvasExists, true, '#surface canvas must exist')
      assert(snap.width > 0 && snap.height > 0, `Expected #surface canvas dimensions > 0, got ${snap.width}x${snap.height}`)
      assert(snap.accessButtons > 0 && snap.accessInputs > 0, `Expected interactive #access elements, got buttons=${snap.accessButtons}, inputs=${snap.accessInputs}`)
      assert(snap.nonZeroAlpha > 0, 'Expected non-blank painted pixels on Wasm canvas')
      assert.equal(snap.errorHidden, true, `Expected #error hidden, but visible with: "${snap.errorText}"`)
      return { width: snap.width, height: snap.height, controls: snap.accessButtons + snap.accessInputs }
    })

    // 6.3 Live Editing via CDP Input.dispatchKeyEvent
    await runCheck('liveEditing', async () => {
      const excBefore = runtimeExceptions.length
      const beforeEdit = await cdp.evaluate(`(() => {
        const surface = document.getElementById('surface')
        surface?.focus()
        const inp = document.querySelector('#access input')
        return {
          focusedId: document.activeElement?.id || document.activeElement?.tagName || '',
          initialFormula: inp ? inp.value : null,
        }
      })()`)

      await dispatchSpecialKey(cdp, 'ArrowDown', 'ArrowDown', 40)
      await sleep(60)

      const afterDown = await cdp.evaluate(`(() => {
        const inp = document.querySelector('#access input')
        return inp ? inp.value : null
      })()`)

      for (const ch of 'Deneme42') {
        await dispatchCharKey(cdp, ch)
        await sleep(20)
      }
      await dispatchSpecialKey(cdp, 'Enter', 'Enter', 13)
      await sleep(80)

      // Move back up to A2 to confirm the committed value in the formula bar
      await dispatchSpecialKey(cdp, 'ArrowUp', 'ArrowUp', 38)
      await sleep(60)

      const afterCommit = await cdp.evaluate(`(() => {
        const access = document.getElementById('access')
        const inp = access ? access.querySelector('input') : null
        const errEl = document.getElementById('error')
        const canvas = document.querySelector('#surface canvas')
        return {
          committedValue: inp ? inp.value : null,
          controlCount: access ? access.querySelectorAll('button, input').length : 0,
          canvasOk: !!(canvas && canvas.width > 0 && canvas.height > 0),
          errorHidden: errEl?.hidden === true,
          errorText: errEl?.textContent || '',
        }
      })()`)

      assert.equal(runtimeExceptions.length, excBefore, `Runtime exceptions thrown during live editing: ${JSON.stringify(runtimeExceptions.slice(excBefore))}`)
      assert.equal(afterCommit.errorHidden, true, `#error became visible during editing: "${afterCommit.errorText}"`)
      assert.equal(afterCommit.canvasOk, true, 'Canvas unhealthy after live editing')
      assert(afterCommit.controlCount > 0, '#access lost interactive elements after live editing')
      assert.equal(afterCommit.committedValue, 'Deneme42', `Expected committed cell value "Deneme42", got "${afterCommit.committedValue}" (initial="${beforeEdit.initialFormula}", afterDown="${afterDown}")`)
      return { before: afterDown, committed: afterCommit.committedValue, controls: afterCommit.controlCount }
    })

    // 6.4 Real .xlsx Upload with xl/pivotTables/pivotTable1.xml via file input
    await runCheck('xlsxPivotUploadWarning', async () => {
      const xlsxBytes = buildPivotXlsx()
      const b64 = xlsxBytes.toString('base64')

      const injected = await cdp.evaluate(`(() => {
        const input = document.getElementById('csv-file-input') || document.getElementById('file-input')
        if (!input) return { found: false }
        const bin = atob(${JSON.stringify(b64)})
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        const file = new File(
          [bytes],
          'pivot-uyumluluk.xlsx',
          { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        )
        const dt = new DataTransfer()
        dt.items.add(file)
        input.files = dt.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
        return { found: true, inputId: input.id, byteLength: bytes.length }
      })()`)

      assert.equal(injected.found, true, 'File input element (#csv-file-input / #file-input) not found in DOM')

      await sleep(850)

      const statusSnap = await cdp.evaluate(`(() => {
        const pill = document.getElementById('save-status')
        const textEl = pill ? pill.querySelector('.save-status-text') : null
        const errEl = document.getElementById('error')
        const formulaInp = document.querySelector('#access input')
        return {
          pillExists: !!pill,
          hidden: pill ? pill.hidden : true,
          kind: pill ? (pill.dataset.kind || '') : '',
          text: textEl ? textEl.textContent : (pill ? pill.textContent : ''),
          title: pill ? (pill.title || '') : '',
          activeCellValue: formulaInp ? formulaInp.value : null,
          errorHidden: errEl?.hidden === true,
          errorText: errEl?.textContent || '',
        }
      })()`)

      assert.equal(statusSnap.errorHidden, true, `#error visible after XLSX upload: "${statusSnap.errorText}"`)
      assert.equal(statusSnap.pillExists, true, '#save-status element missing from DOM')
      assert.equal(
        statusSnap.hidden,
        false,
        `Expected #save-status to be visible (!hidden) after uploading PivotTable .xlsx, but hidden=true (text="${statusSnap.text}", title="${statusSnap.title}", activeCell="${statusSnap.activeCellValue}")`,
      )
      assert(
        /pivot/i.test(statusSnap.text),
        `Expected #save-status Turkish compatibility warning mentioning "pivot", got text="${statusSnap.text}"`,
      )
      return {
        inputId: injected.inputId,
        xlsxBytes: injected.byteLength,
        saveStatusText: statusSnap.text,
        kind: statusSnap.kind,
      }
    })

    // 6.5 Zero Console/Runtime Errors & Zero External Network Requests
    await runCheck('zeroErrorsAndZeroExternalNetwork', async () => {
      assert.equal(
        runtimeExceptions.length,
        0,
        `Expected 0 Runtime.exceptionThrown events, got ${runtimeExceptions.length}: ${JSON.stringify(runtimeExceptions)}`,
      )
      assert.equal(
        consoleErrors.length,
        0,
        `Expected 0 console.error / Log error events, got ${consoleErrors.length}: ${JSON.stringify(consoleErrors)}`,
      )
      assert.equal(
        externalRequests.length,
        0,
        `Expected 0 external network requests, got ${externalRequests.length}: ${JSON.stringify(externalRequests)}`,
      )
      assert.equal(
        loadingFailures.length,
        0,
        `Expected 0 Network.loadingFailed events, got ${loadingFailures.length}: ${JSON.stringify(loadingFailures)}`,
      )
      return {
        totalLocalRequests: networkRequests.length,
        externalRequests: externalRequests.length,
        loadingFailures: loadingFailures.length,
        consoleErrors: consoleErrors.length,
        runtimeExceptions: runtimeExceptions.length,
      }
    })

    assert.equal(
      assertionFailures.length,
      0,
      `E2E browser suite had ${assertionFailures.length} failing check(s):\n`
      + assertionFailures.map(f => `  - ${f.name}: ${f.message}`).join('\n'),
    )

    timings.totalMs = Number((performance.now() - tStart).toFixed(1))
    console.log('E2E_BROWSER_PASS', {
      checksPassed: 5,
      runtimeExceptions: runtimeExceptions.length,
      consoleErrors: consoleErrors.length,
      networkRequests: networkRequests.length,
      externalRequests: externalRequests.length,
      loadingFailures: loadingFailures.length,
      httpServedResponses: distServer.served.length,
      timings,
    })
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close', {}, 1200) } catch {}
      cdp.close()
    }
    await terminateBrowserProcess(browserProc)
    if (distServer) {
      await distServer.close()
    }
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 })
    } catch {}
  }
}

await main()
