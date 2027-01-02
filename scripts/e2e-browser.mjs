import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { buildZip } from './lib/zip.mjs'
import {
  locateBrowser,
  sleep,
  startDistServer,
  waitForDevToolsEndpoint,
  resolvePageWebSocketUrl,
  createCdpSession,
  terminateBrowserProcess,
} from './lib/cdp.mjs'

const ROOT_DIR = path.resolve(import.meta.dirname, '..')
const DIST_DIR = path.join(ROOT_DIR, 'dist')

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
