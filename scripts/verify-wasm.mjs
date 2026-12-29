import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import {
  ABI_VERSION, HEADER_WORDS, HEADER_BYTES, HEADER, STRIDE, EV, EDIT_OP, A11Y, ROLE,
} from '../host/vendor/abi.js'

const wasmPath = resolve('dist/surface.wasm')
const bytes = readFileSync(wasmPath)
const { module, instance } = await WebAssembly.instantiate(bytes, {})
const e = instance.exports

// 1. Zero Wasm imports (strict sandbox isolation)
assert.equal(WebAssembly.Module.imports(module).length, 0, 'Wasm module must have zero imports')

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

function alloc(n) {
  const ptr = e.blood_alloc(n, 16) >>> 0
  assert(ptr > 0, `blood_alloc(${n}) failed`)
  return ptr
}

function readHeader(ptr) {
  const dv = new DataView(e.memory.buffer, ptr, HEADER_BYTES)
  return {
    abi: dv.getUint32(HEADER.abi, true),
    flags: dv.getUint32(HEADER.flags, true),
    quads: dv.getUint32(HEADER.quads, true),
    runs: dv.getUint32(HEADER.runs, true),
    controls: dv.getUint32(HEADER.controls, true),
    textBytes: dv.getUint32(HEADER.textBytes, true),
    nameBytes: dv.getUint32(HEADER.nameBytes, true),
    focus: dv.getBigUint64(HEADER.focus, true),
    focusRev: dv.getBigUint64(HEADER.focusRev, true),
  }
}

function readControls(handle, h) {
  const cPtr = alloc(Math.max(1, h.controls) * STRIDE.control)
  const nPtr = alloc(Math.max(1, h.nameBytes))
  try {
    const nc = e.read_surface_controls(handle, cPtr, h.controls) >>> 0
    const nn = e.read_surface_names(handle, nPtr, h.nameBytes) >>> 0
    const out = []
    for (let i = 0; i < nc; i++) {
      const p = cPtr + i * STRIDE.control
      const dv = new DataView(e.memory.buffer, p, STRIDE.control)
      const lat = dv.getUint32(A11Y.labelAt, true), llen = dv.getUint32(A11Y.labelLen, true)
      const vat = dv.getUint32(A11Y.valueAt, true), vlen = dv.getUint32(A11Y.valueLen, true)
      out.push({
        id: dv.getBigUint64(A11Y.id, true),
        role: dv.getUint8(A11Y.role),
        name: decoder.decode(new Uint8Array(e.memory.buffer, nPtr + lat, Math.min(llen, nn))),
        value: decoder.decode(new Uint8Array(e.memory.buffer, nPtr + vat, Math.min(vlen, nn))),
      })
    }
    return out
  } finally {
    e.blood_free(cPtr, Math.max(1, h.controls) * STRIDE.control)
    e.blood_free(nPtr, Math.max(1, h.nameBytes))
  }
}

function readText(handle, h) {
  if (!h.textBytes) return ''
  const ptr = alloc(h.textBytes)
  try {
    const got = e.read_surface_text(handle, ptr, h.textBytes) >>> 0
    return decoder.decode(new Uint8Array(e.memory.buffer, ptr, got))
  } finally {
    e.blood_free(ptr, h.textBytes)
  }
}

function withBytes(strOrBytes, fn) {
  const raw = (strOrBytes instanceof Uint8Array) ? strOrBytes : encoder.encode(strOrBytes)
  const ptr = alloc(Math.max(1, raw.length))
  try {
    new Uint8Array(e.memory.buffer, ptr, raw.length).set(raw)
    return fn(ptr, raw.length)
  } finally {
    e.blood_free(ptr, Math.max(1, raw.length))
  }
}

function copyOutBytes(lenFn, copyFn, handle) {
  const n = lenFn(handle) >>> 0
  if (n === 0) return new Uint8Array(0)
  const ptr = alloc(n)
  try {
    const got = copyFn(handle, ptr, n) >>> 0
    return new Uint8Array(e.memory.buffer, ptr, Math.min(got, n)).slice()
  } finally {
    e.blood_free(ptr, n)
  }
}

function copyOut(lenFn, copyFn, handle) {
  const n = lenFn(handle) >>> 0
  if (n === 0) return ''
  const ptr = alloc(n)
  try {
    const got = copyFn(handle, ptr, n) >>> 0
    return decoder.decode(new Uint8Array(e.memory.buffer, ptr, Math.min(got, n)))
  } finally {
    e.blood_free(ptr, n)
  }
}

if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors()
const handle = e.open_surface(1280, 800, 1)
assert(handle !== 0n, 'open_surface failed')

const hdrPtr = alloc(HEADER_BYTES)
let ts = 1_000_000n
function step(kind = 0, mods = 0, a = 0, b = 0) {
  ts += 1_000_000n
  const ok = e.step_surface(handle, ts, kind, mods, a, b, hdrPtr, HEADER_WORDS)
  assert(ok > 0, `step_surface(${kind}, ${mods}, ${a}, ${b}) failed`)
  return readHeader(hdrPtr)
}

try {
  // 2. Initial frame renders sample workbook with bounded virtualized nodes
  const h0 = step(0, 0, 0, 0)
  assert.equal(h0.abi, ABI_VERSION)
  assert(h0.quads > 100 && h0.quads < 1200, `expected bounded quads, got ${h0.quads}`)
  assert(h0.runs > 30, `expected text runs, got ${h0.runs}`)
  const text0 = readText(handle, h0)
  assert(text0.includes('BloodSheet'), 'missing brand')
  assert(text0.includes('Mekanik Klavye'), 'missing sample data')
  assert(text0.includes('₺189.030'), 'missing TRY currency formatted =SUM(E2:E6)')

  // 3. Keyboard navigation (ArrowDown -> A2) + Formula bar TextField value check
  const h1 = step(EV.key, 0, 63233, 0) // HOST_KEY_DOWN
  const ctrls1 = readControls(handle, h1)
  const formulaCtrl = ctrls1.find(c => c.role === ROLE.textField)
  assert(formulaCtrl, 'missing formula TextField control')
  assert.equal(formulaCtrl.value, 'Mekanik Klavye')

  // 4. Focus in-cell editor via F2, edit cell with Turkish characters, commit with Enter
  const hFocus = step(EV.key, 0, 63237, 0) // HOST_KEY_F2 opens & focuses in-cell editor
  const focusCtrls = readControls(handle, hFocus)
  const focusedField = focusCtrls.find(c => c.id === hFocus.focus && c.role === ROLE.textField)
  assert(focusedField, 'F2 should focus active TextField (in-cell editor)')
  const curBytes = encoder.encode(focusedField.value).length
  const editOk = withBytes('Şubat Çalışan', (ptr, len) =>
    e.edit_surface(handle, focusedField.id, ts + 500n, hFocus.focusRev, EDIT_OP.paste, 0, curBytes, ptr, len)
  )
  assert(editOk, 'edit_surface Turkish text failed')
  const h2 = step(EV.key, 0, 13, 0) // Enter commits A2 and moves to A3
  const text2 = readText(handle, h2)
  assert(text2.includes('Şubat Çalışan'), 'Turkish cell edit not rendered')

  // 5. Undo (Ctrl+Z) reverts A2 back to Mekanik Klavye, Redo (Ctrl+Y) restores Şubat Çalışan
  const hUndo = step(EV.key, 1, 'z'.codePointAt(0), 0)
  assert(readText(handle, hUndo).includes('Mekanik Klavye'), 'Undo failed')
  const hRedo = step(EV.key, 1, 'y'.codePointAt(0), 0)
  assert(readText(handle, hRedo).includes('Şubat Çalışan'), 'Redo failed')

  // 6. Pending host action check (Ctrl+S -> ACTION_SAVE_CSV = 2)
  step(EV.key, 1, 's'.codePointAt(0), 0)
  assert.equal(e.sheet_take_pending_action(handle) >>> 0, 2, 'Ctrl+S should queue ACTION_SAVE_CSV')
  assert.equal(e.sheet_take_pending_action(handle) >>> 0, 0, 'pending action should clear after take')

  // 7. Theme toggle export
  assert.equal(e.sheet_is_dark_theme(handle) >>> 0, 0, 'default theme should be light')

  // 8. CSV import (Turkish semicolon + BOM + cycle + formula) & CSV export round-trip
  const bomCsv = '\uFEFFÜrün;Değer;Sonuç;Döngü\r\nİstanbul;100;=B2*3;=D2+1\r\nİzmir;250;=IF(B3>200,"Yüksek","Normal");42\r\n'
  const importedRows = withBytes(bomCsv, (ptr, len) => e.sheet_import_csv(handle, ptr, len) >>> 0)
  assert.equal(importedRows, 3, 'expected 3 imported CSV rows')
  const hCsv = step(0, 0, 0, 0)
  const csvScreen = readText(handle, hCsv)
  assert(csvScreen.includes('İstanbul'), 'missing imported Turkish city')
  assert(csvScreen.includes('300'), 'missing evaluated formula =B2*3')
  assert(csvScreen.includes('Yüksek'), 'missing evaluated =IF')
  assert(csvScreen.includes('#CYCLE!'), 'missing #CYCLE! detection')

  const exported = copyOut(e.sheet_export_csv_len, e.sheet_export_csv_copy, handle)
  assert(exported.includes('İstanbul') && exported.includes('=B2*3'), 'CSV export missing expected content')

  // 9. TSV clipboard copy & paste
  const tsv = copyOut(e.sheet_copy_selection_tsv_len, e.sheet_copy_selection_tsv_copy, handle)
  assert.equal(tsv, 'Ürün')
  const pastedCount = withBytes('Bursa\t500\t=B1+10', (ptr, len) => e.sheet_paste_tsv(handle, ptr, len) >>> 0)
  assert.equal(pastedCount, 3)

  // 10. Pure Blood OOXML .xlsx export -> ZIP magic check -> re-import multi-sheet round-trip
  const xlsxLen = e.sheet_export_xlsx_len(handle) >>> 0
  assert(xlsxLen > 400, `expected valid xlsx size, got ${xlsxLen}`)
  const xlsxPtr = alloc(xlsxLen)
  let xlsxBytes
  try {
    const got = e.sheet_export_xlsx_copy(handle, xlsxPtr, xlsxLen) >>> 0
    assert.equal(got, xlsxLen, 'xlsx copy length mismatch')
    xlsxBytes = new Uint8Array(e.memory.buffer, xlsxPtr, got).slice()
  } finally {
    e.blood_free(xlsxPtr, xlsxLen)
  }
  assert(xlsxBytes[0] === 0x50 && xlsxBytes[1] === 0x4b && xlsxBytes[2] === 0x03 && xlsxBytes[3] === 0x04, 'xlsx must start with PK\\x03\\x04')

  const impPtr = alloc(xlsxBytes.length)
  let xlsxRows
  try {
    new Uint8Array(e.memory.buffer, impPtr, xlsxBytes.length).set(xlsxBytes)
    xlsxRows = e.sheet_import_xlsx(handle, impPtr, xlsxBytes.length) >>> 0
  } finally {
    e.blood_free(impPtr, xlsxBytes.length)
  }
  assert.equal(xlsxRows, 5, 'xlsx multi-sheet re-import should return max rows (5 from Özet sheet)')
  const hXlsx = step(0, 0, 0, 0)
  const xlsxScreen = readText(handle, hXlsx)
  assert(xlsxScreen.includes('XLSX yüklendi'), 'expected XLSX status message')
  assert(xlsxScreen.includes('İstanbul') && xlsxScreen.includes('300') && xlsxScreen.includes('Yüksek'), 'xlsx round-trip values missing')

  // 11. Right-click context menu opens on target cell, shows Phase 5 & 6 actions, and closes on Escape
  // Cell C3 is at x = 52 + 2*112 + 30 = 306, y = 44 + 32 + 36 + 26 + 2*26 + 10 = 200
  const hCtx = step(EV.down, 1 << 16, Math.round(306 * 16), Math.round(200 * 16))
  const ctxText = readText(handle, hCtx)
  assert(ctxText.includes('Hücre C3'), `expected context menu on C3, got tail: ${ctxText.slice(-200)}`)
  assert(ctxText.includes('Üste Satır Ekle') && ctxText.includes('Sola Sütun Ekle') && ctxText.includes('Hücreleri Birleştir'), 'missing Phase 5/6 context menu entries')
  const hEsc = step(EV.key, 0, 27, 0)
  assert(!readText(handle, hEsc).includes('Üste Satır Ekle'), 'Escape should close context menu')

  // 12. Phase 5 & 6: Type-to-Edit + Ctrl+B Bold + Ctrl+F Find bar + Drag Range Select + edit_rev
  const revBefore = e.sheet_edit_rev(handle) >>> 0
  const typedOk = withBytes('İ', (ptr, len) => e.sheet_begin_type(handle, ptr, len) >>> 0)
  assert.equal(typedOk, 1, 'sheet_begin_type should succeed')
  const hTyped = step(0, 0, 0, 0)
  const ctrlsTyped = readControls(handle, hTyped)
  const fTyped = ctrlsTyped.find(c => c.role === ROLE.textField)
  assert.equal(fTyped.value, 'İ', 'type-to-edit should populate formula field with typed Turkish char')
  step(EV.key, 0, 13, 0) // Commit 'İ' into C3
  const revAfter = e.sheet_edit_rev(handle) >>> 0
  assert(revAfter > revBefore, 'sheet_edit_rev should increment after edit')

  // Bold shortcut Ctrl+B updates status
  const hBold = step(EV.key, 1, 'b'.codePointAt(0), 0)
  assert(readText(handle, hBold).includes('Kalın yazı güncellendi'), 'Ctrl+B should toggle bold style')

  // Open Find bar with Ctrl+F and close with Escape
  const hFind = step(EV.key, 1, 'f'.codePointAt(0), 0)
  assert(readText(handle, hFind).includes('Ara:') && readText(handle, hFind).includes('Değiştir:'), 'Ctrl+F should open Find & Replace bar')
  const hFindClose = step(EV.key, 0, 27, 0)
  assert(!readText(handle, hFindClose).includes('Değiştir:'), 'Escape should close Find bar')

  // Drag-select range from B2 (x=180, y=176) to D4 (x=420, y=228)
  step(EV.down, 0, Math.round(180 * 16), Math.round(176 * 16))
  step(EV.move, 0, Math.round(420 * 16), Math.round(228 * 16))
  const hDrag = step(EV.up, 0, Math.round(420 * 16), Math.round(228 * 16))
  assert(readText(handle, hDrag).includes('B2:D4'), 'drag select should select B2:D4')

  // 13. Phase 7 & 11: Formula Engine 2.0 + Keyboard Autocomplete Navigation (ArrowDown + Tab)
  e.sheet_set_today_serial(handle, 46022.0, 46022.5)
  step(EV.down, 0, Math.round(180 * 16), Math.round(350 * 16)) // Select an empty cell around row 8-9
  const acOk = withBytes('=SUM', (ptr, len) => e.sheet_begin_type(handle, ptr, len) >>> 0)
  assert.equal(acOk, 1, 'sheet_begin_type for autocomplete failed')
  const hAc = step(0, 0, 0, 0)
  const acText = readText(handle, hAc)
  assert(acText.includes('SUMIFS') && acText.includes('SUMPRODUCT'), 'formula autocomplete popover should list SUMIFS & SUMPRODUCT')

  // Phase 11 keyboard autocomplete: ArrowDown (63233) selects second suggestion (SUMIF), Tab (9) completes it
  assert.equal(e.sheet_autocomplete_key(handle, 63233) >>> 0, 1, 'autocomplete ArrowDown should be handled')
  assert.equal(e.sheet_autocomplete_key(handle, 9) >>> 0, 1, 'autocomplete Tab should accept suggestion')
  const hAcTab = step(0, 0, 0, 0)
  const acField = readControls(handle, hAcTab).find(c => c.role === ROLE.textField)
  assert(acField && acField.value.startsWith('=SUMIF('), `expected =SUMIF( after ArrowDown+Tab, got ${acField?.value}`)

  // Phase 11 point-and-click formula ref insertion: click E2 (x=540, y=176) while editing =SUMIF(
  step(EV.down, 0, Math.round(540 * 16), Math.round(176 * 16))
  const hPick = step(EV.up, 0, Math.round(540 * 16), Math.round(176 * 16))
  const pickField = readControls(handle, hPick).find(c => c.role === ROLE.textField)
  assert(pickField && pickField.value.includes('=SUMIF(E2'), `expected point-and-click ref E2, got ${pickField?.value}`)
  step(EV.key, 0, 27, 0) // Escape formula edit

  // Test REGEXEXTRACT + TODAY + DATE via paste_tsv
  const p7Count = withBytes(
    '=REGEXEXTRACT("Kod: TR-9052","TR-([0-9]+)")\t=TODAY()\t=SUMIFS(E2:E6,F2:F6,"Yüksek")',
    (ptr, len) => e.sheet_paste_tsv(handle, ptr, len) >>> 0
  )
  assert.equal(p7Count, 3, 'Phase 7 formula paste failed')
  const hP7 = step(0, 0, 0, 0)
  const p7Text = readText(handle, hP7)
  assert(p7Text.includes('9052'), 'REGEXEXTRACT should evaluate to 9052')
  assert(p7Text.includes('46022'), 'TODAY() should evaluate to synced serial 46022')

  // 14. Phase 8, 9, 11 & Ribbon UX: Tabbed Ribbon controls + unified Dışa Aktar ▾ menu + ODS/PDF export
  const p8Check = withBytes('=SUBTOTAL(9,B1:B3)', (ptr, len) => e.sheet_paste_tsv(handle, ptr, len) >>> 0)
  assert.equal(p8Check, 1, 'SUBTOTAL paste failed')
  const hP8 = step(0, 0, 0, 0)
  const p8Text = readText(handle, hP8)
  assert(p8Text.includes('Giriş') && p8Text.includes('Ekle') && p8Text.includes('Veri') && p8Text.includes('Görünüm'), 'Tabbed Ribbon headers missing')
  assert(p8Text.includes('Kaydır') && p8Text.includes('Dışa Aktar') && p8Text.includes('Tablo') && p8Text.includes('Biçim'), 'Ribbon Home controls missing')

  // Export ODS -> verify ZIP magic -> re-import ODS
  const odsLen = e.sheet_export_ods_len(handle) >>> 0
  assert(odsLen > 300, `expected valid ods size, got ${odsLen}`)
  const odsPtr = alloc(odsLen)
  let odsBytes
  try {
    const got = e.sheet_export_ods_copy(handle, odsPtr, odsLen) >>> 0
    assert.equal(got, odsLen, 'ods copy length mismatch')
    odsBytes = new Uint8Array(e.memory.buffer, odsPtr, got).slice()
  } finally {
    e.blood_free(odsPtr, odsLen)
  }
  assert(odsBytes[0] === 0x50 && odsBytes[1] === 0x4b, 'ods must be ZIP archive')
  const odsImpPtr = alloc(odsBytes.length)
  try {
    new Uint8Array(e.memory.buffer, odsImpPtr, odsBytes.length).set(odsBytes)
    const odsRows = e.sheet_import_ods(handle, odsImpPtr, odsBytes.length) >>> 0
    assert(odsRows > 0 && odsRows !== 0xffffffff, `ods re-import failed: ${odsRows}`)
  } finally {
    e.blood_free(odsImpPtr, odsBytes.length)
  }

  // Export PDF -> verify %PDF-1.4 header & %%EOF trailer
  const pdfLen = e.sheet_export_pdf_len(handle) >>> 0
  assert(pdfLen > 600, `expected valid pdf size, got ${pdfLen}`)
  const pdfPtr = alloc(pdfLen)
  let pdfStr
  try {
    const got = e.sheet_export_pdf_copy(handle, pdfPtr, pdfLen) >>> 0
    assert.equal(got, pdfLen, 'pdf copy length mismatch')
    pdfStr = decoder.decode(new Uint8Array(e.memory.buffer, pdfPtr, got))
  } finally {
    e.blood_free(pdfPtr, pdfLen)
  }
  assert(pdfStr.startsWith('%PDF-1.4\n') && pdfStr.endsWith('%%EOF\n'), 'invalid PDF 1.4 structure')

  // 15. Phase 10: Pure Blood SQLite 3 binary export -> header check -> re-import round-trip
  const sqLen = e.sheet_export_sqlite_len(handle) >>> 0
  assert(sqLen >= 8192 && (sqLen % 4096) === 0, `expected valid sqlite 4096-aligned size, got ${sqLen}`)
  const sqPtr = alloc(sqLen)
  let sqBytes
  try {
    const got = e.sheet_export_sqlite_copy(handle, sqPtr, sqLen) >>> 0
    assert.equal(got, sqLen, 'sqlite copy length mismatch')
    sqBytes = new Uint8Array(e.memory.buffer, sqPtr, got).slice()
  } finally {
    e.blood_free(sqPtr, sqLen)
  }
  assert.equal(decoder.decode(sqBytes.subarray(0, 15)), 'SQLite format 3', 'sqlite header magic mismatch')
  const sqImpPtr = alloc(sqBytes.length)
  try {
    new Uint8Array(e.memory.buffer, sqImpPtr, sqBytes.length).set(sqBytes)
    const sqRows = e.sheet_import_sqlite(handle, sqImpPtr, sqBytes.length) >>> 0
    assert(sqRows > 0 && sqRows !== 0xffffffff, `sqlite re-import failed: ${sqRows}`)
  } finally {
    e.blood_free(sqImpPtr, sqBytes.length)
  }

  // 16. Phase 12: Dynamic Array Spill + Sparkline + Local SQL + JSON + Markdown + Encrypted .bsheet (100k PBKDF2 + ChaCha20-Poly1305)
  assert(p8Text.includes('Boya') && p8Text.includes('Kitaplar') && p8Text.includes('%100') && p8Text.includes('Özel Yapıştır'), 'Phase 12 & Ribbon UI controls missing')

  // JSON export -> re-import round-trip
  const jLen = e.sheet_export_json_len(handle) >>> 0
  assert(jLen > 40, `expected valid JSON export, got ${jLen}`)
  const jPtr = alloc(jLen)
  let jBytes
  try {
    const got = e.sheet_export_json_copy(handle, jPtr, jLen) >>> 0
    assert.equal(got, jLen, 'json copy mismatch')
    jBytes = new Uint8Array(e.memory.buffer, jPtr, got).slice()
  } finally {
    e.blood_free(jPtr, jLen)
  }
  const jParsed = JSON.parse(decoder.decode(jBytes))
  assert(Array.isArray(jParsed) && jParsed.length > 0, 'exported JSON must be non-empty array')

  // Markdown table export
  const mdLen = e.sheet_copy_markdown_len(handle) >>> 0
  assert(mdLen > 20, `expected valid Markdown table, got ${mdLen}`)
  const mdPtr = alloc(mdLen)
  let mdStr
  try {
    const got = e.sheet_copy_markdown_copy(handle, mdPtr, mdLen) >>> 0
    mdStr = decoder.decode(new Uint8Array(e.memory.buffer, mdPtr, got))
  } finally {
    e.blood_free(mdPtr, mdLen)
  }
  assert(mdStr.includes('|') && mdStr.includes('---'), 'markdown table missing delimiters')

  // Real 600,000-iteration WebCrypto PBKDF2 + ChaCha20-Poly1305 encrypted .bsheet round-trip
  const subtle = globalThis.crypto?.subtle
  assert(subtle, 'WebCrypto subtle is required for 600k PBKDF2 verification')
  const BSHEET_DEFAULT_ITERS = 600_000
  const pwdEnc = encoder.encode('BloodSheet#2026!')
  const saltNonce = new Uint8Array(28)
  for (let i = 0; i < 28; i++) saltNonce[i] = (i * 7 + 3) & 0xff

  async function deriveBsheetKey(passwordBytes, salt, iters) {
    const baseKey = await subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits'])
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iters },
      baseKey,
      256,
    )
    return new Uint8Array(bits)
  }

  function exportBsheetWithKey(key, sn, iters) {
    const kPtr = alloc(key.length)
    const snPtr = alloc(sn.length)
    let outLen = 0
    try {
      new Uint8Array(e.memory.buffer, kPtr, key.length).set(key)
      new Uint8Array(e.memory.buffer, snPtr, sn.length).set(sn)
      outLen = e.sheet_export_bsheet_with_key_len(handle, kPtr, key.length, snPtr, sn.length, iters) >>> 0
    } finally {
      new Uint8Array(e.memory.buffer, kPtr, key.length).fill(0)
      e.blood_free(snPtr, sn.length)
      e.blood_free(kPtr, key.length)
    }
    assert(outLen > 500, `expected valid encrypted .bsheet, got ${outLen}`)
    const outPtr = alloc(outLen)
    try {
      const got = e.sheet_export_bsheet_copy(handle, outPtr, outLen) >>> 0
      return new Uint8Array(e.memory.buffer, outPtr, Math.min(got, outLen)).slice()
    } finally {
      e.blood_free(outPtr, outLen)
    }
  }

  function importBsheetWithKey(data, key) {
    const dPtr = alloc(data.length)
    const kPtr = alloc(key.length)
    try {
      new Uint8Array(e.memory.buffer, dPtr, data.length).set(data)
      new Uint8Array(e.memory.buffer, kPtr, key.length).set(key)
      return e.sheet_import_bsheet_with_key(handle, dPtr, data.length, kPtr, key.length) >>> 0
    } finally {
      new Uint8Array(e.memory.buffer, kPtr, key.length).fill(0)
      e.blood_free(kPtr, key.length)
      e.blood_free(dPtr, data.length)
    }
  }

  function importBsheetPwd(data, pwd) {
    const dPtr = alloc(data.length)
    const pPtr = alloc(pwd.length)
    try {
      new Uint8Array(e.memory.buffer, dPtr, data.length).set(data)
      new Uint8Array(e.memory.buffer, pPtr, pwd.length).set(pwd)
      return e.sheet_import_bsheet(handle, dPtr, data.length, pPtr, pwd.length) >>> 0
    } finally {
      e.blood_free(pPtr, pwd.length)
      e.blood_free(dPtr, data.length)
    }
  }

  const key600 = await deriveBsheetKey(pwdEnc, saltNonce.subarray(0, 16), BSHEET_DEFAULT_ITERS)
  const bsBytes = exportBsheetWithKey(key600, saltNonce, BSHEET_DEFAULT_ITERS)
  assert.equal(decoder.decode(bsBytes.subarray(0, 7)), 'BSHEET1', 'bsheet magic mismatch')
  assert.equal(bsBytes[7], 0, 'bsheet magic NUL mismatch')
  const itersHeader = ((bsBytes[8] << 24) | (bsBytes[9] << 16) | (bsBytes[10] << 8) | bsBytes[11]) >>> 0
  assert.equal(itersHeader, BSHEET_DEFAULT_ITERS, 'bsheet header iters mismatch')
  const okRes = importBsheetWithKey(bsBytes, key600)
  assert(okRes > 0 && okRes < 0xfffffff0, `valid 600k .bsheet decrypt failed: ${okRes}`)

  // Wrong 32-byte key must return 0xfffffffe
  const wrongKey = new Uint8Array(32).fill(0x5a)
  assert.equal(importBsheetWithKey(bsBytes, wrongKey), 0xfffffffe, 'wrong key must return 0xfffffffe')

  // Single-byte header / ciphertext tamper must return 0xfffffffe
  for (const idx of [8, 9, 12, 28, 40]) {
    const tampered = bsBytes.slice()
    tampered[idx] ^= 1
    assert.equal(importBsheetWithKey(tampered, key600), 0xfffffffe, `byte ${idx} tamper must return 0xfffffffe`)
  }

  // Out-of-bounds untrusted header iteration counts must return 0xfffffffe
  for (const badIters of [1, 2_000_000]) {
    const tampered = bsBytes.slice()
    tampered[8] = (badIters >>> 24) & 0xff
    tampered[9] = (badIters >>> 16) & 0xff
    tampered[10] = (badIters >>> 8) & 0xff
    tampered[11] = badIters & 0xff
    assert.equal(importBsheetWithKey(tampered, key600), 0xfffffffe, `iters ${badIters} must return 0xfffffffe`)
  }
  key600.fill(0)

  // Cross-compatibility: WebCrypto seal at 10,000 iters opens via pure-Wasm PBKDF2 + raw password
  const key10k = await deriveBsheetKey(pwdEnc, saltNonce.subarray(0, 16), 10_000)
  const bs10k = exportBsheetWithKey(key10k, saltNonce, 10_000)
  const crossRes = importBsheetPwd(bs10k, pwdEnc)
  assert(crossRes > 0 && crossRes < 0xfffffff0, `WebCrypto -> pure-Wasm PBKDF2 cross-compat failed: ${crossRes}`)
  key10k.fill(0)

  // Local SQL query execution over active sheet
  const sqlRes = withBytes('SELECT * FROM Satışlar LIMIT 3', (ptr, len) => e.sheet_run_sql(handle, ptr, len) >>> 0)
  assert(sqlRes > 0 && sqlRes !== 0xffffffff, `sheet_run_sql failed: ${sqlRes}`)
  const hSql = step(0, 0, 0, 0)
  assert(readText(handle, hSql).includes('SQL Sonuç'), 'SQL query should open SQL Sonuç sheet')

  // 16b. Stage C+D: Standalone SVG vector chart export check
  const svgStr = copyOut(e.sheet_export_chart_svg_len, e.sheet_export_chart_svg_copy, handle)
  assert(svgStr.startsWith('<svg ') && svgStr.trimEnd().endsWith('</svg>'), `invalid SVG chart export: ${svgStr.slice(0, 80)}`)

  // 16c. Asama 2: Safe CSV formula-injection guard + A:A / A1# XLSX roundtrip + Import Report ABI
  assert(typeof e.sheet_export_csv_safe_len === 'function', 'missing sheet_export_csv_safe_len export')
  assert(typeof e.sheet_import_report_flags === 'function', 'missing sheet_import_report_flags export')
  assert(typeof e.sheet_import_report_len === 'function', 'missing sheet_import_report_len export')
  assert(typeof e.sheet_import_report_copy === 'function', 'missing sheet_import_report_copy export')

  // Reset active sheet to sheet 0 before importing Asama 2 test CSV so XLSX roundtrip stays on sheet 0
  const resetRes = withBytes(xlsxBytes, (ptr, len) => e.sheet_import_xlsx(handle, ptr, len) >>> 0)
  assert(resetRes > 0 && resetRes !== 0xffffffff, `reset to sheet 0 failed: ${resetRes}`)

  const safeCsvInput = '10,-42.5,-5 TL,@SUM(1;2),"=SEQUENCE(3,1,10,5)","=SUM(A:A)","=SUM(E1#)"\n20,100,ok,plain,,,\n'
  const impSafe = withBytes(safeCsvInput, (ptr, len) => e.sheet_import_csv(handle, ptr, len) >>> 0)
  assert.equal(impSafe, 2, `Asama 2 CSV import expected 2 rows, got ${impSafe}`)

  const safeOut = copyOut(e.sheet_export_csv_safe_len, e.sheet_export_csv_copy, handle)
  assert(safeOut.includes('-42.5') && !safeOut.includes("'-42.5"), `safe CSV must NOT mangle negative number -42.5: ${safeOut}`)
  assert(safeOut.includes("'-5 TL"), `safe CSV must guard leading '-' text: ${safeOut}`)
  assert(safeOut.includes("'@SUM(1;2)"), `safe CSV must guard leading '@' text: ${safeOut}`)
  assert(safeOut.includes('30') && safeOut.includes('45'), `expected SUM(A:A)=30 and SUM(E1#)=45 in safe CSV: ${safeOut}`)

  // XLSX export -> re-import roundtrip of A:A, SEQUENCE dynamic array, and E1# (ANCHORARRAY)
  const a2XlsxLen = e.sheet_export_xlsx_len(handle) >>> 0
  assert(a2XlsxLen > 200, `Asama 2 XLSX export too small: ${a2XlsxLen}`)
  const a2Xlsx = copyOutBytes(e.sheet_export_xlsx_len, e.sheet_export_xlsx_copy, handle)
  const a2Imp = withBytes(a2Xlsx, (ptr, len) => e.sheet_import_xlsx(handle, ptr, len) >>> 0)
  assert(a2Imp > 0 && a2Imp !== 0xffffffff, `Asama 2 XLSX re-import failed: ${a2Imp}`)
  const a2Flags = e.sheet_import_report_flags(handle) >>> 0
  assert.equal(a2Flags & 16, 0, `Asama 2 XLSX roundtrip had value mismatches (flags=${a2Flags})`)
  const a2After = copyOut(e.sheet_export_csv_safe_len, e.sheet_export_csv_copy, handle)
  assert(a2After.includes('30') && a2After.includes('45'), `Asama 2 XLSX roundtrip lost A:A or E1# values: ${a2After}`)

  // OLE/CFB encrypted .xlsx / legacy .xls magic detection via import report ABI
  const oleFake = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  const oleRes = withBytes(oleFake, (ptr, len) => e.sheet_import_xlsx(handle, ptr, len) >>> 0)
  assert.equal(oleRes, 0xffffffff, `OLE/CFB input must fail sheet_import_xlsx`)
  const oleFlags = e.sheet_import_report_flags(handle) >>> 0
  assert((oleFlags & 32) !== 0, `OLE/CFB must set XLSX_FLAG_ENCRYPTED_OR_XLS (32), got flags=${oleFlags}`)
  const oleRep = copyOut(e.sheet_import_report_len, e.sheet_import_report_copy, handle)
  assert(oleRep.includes('OLE/CFB') || oleRep.includes('Şifreli'), `expected OLE/CFB message in import report: ${oleRep}`)

  // 16d. Asama 3: Zero-Data (Schema-Only) Wasm ABI verification (must leak ZERO cell values)
  assert(typeof e.sheet_export_schema_len === 'function', 'missing sheet_export_schema_len export')
  assert(typeof e.sheet_export_schema_strict_len === 'function', 'missing sheet_export_schema_strict_len export')
  assert(typeof e.sheet_export_schema_copy === 'function', 'missing sheet_export_schema_copy export')

  const secretCsv = 'Personel,Tutar\nSECRET_IBAN_TR999999,88776655\n'
  const impSec = withBytes(secretCsv, (ptr, len) => e.sheet_import_csv(handle, ptr, len) >>> 0)
  assert.equal(impSec, 2, `secret CSV import expected 2 rows, got ${impSec}`)
  const schemaRaw = copyOut(e.sheet_export_schema_len, e.sheet_export_schema_copy, handle)
  const schemaObj = JSON.parse(schemaRaw)
  assert.equal(schemaObj.zeroData, true, 'schema must declare zeroData: true')
  assert(Array.isArray(schemaObj.sheets) && schemaObj.sheets.length >= 1, 'schema must list sheets')
  assert(!schemaRaw.includes('SECRET_IBAN_TR999999'), 'Zero-Data schema MUST NOT leak text cell values')
  assert(!schemaRaw.includes('88776655'), 'Zero-Data schema MUST NOT leak numeric cell values')
  assert(schemaRaw.includes('Personel') && schemaRaw.includes('Tutar'), 'schema should include row-0 headers when include_headers=true')
  const strictSchemaRaw = copyOut(e.sheet_export_schema_strict_len, e.sheet_export_schema_copy, handle)
  assert(!strictSchemaRaw.includes('Personel') && !strictSchemaRaw.includes('SECRET_IBAN_TR999999'), 'strict schema must omit row-0 headers too')

  // 17. 10,000+ row scroll stress test (verify constant bounded virtualized geometry)
  for (let i = 0; i < 600; i++) {
    step(EV.key, 0, 63277, 0) // HOST_KEY_PAGE_DOWN (~20 rows per press => row 12,000+)
  }
  const hDeep = step(0, 0, 0, 0)
  assert(hDeep.quads < 1200, `10k+ scroll broke virtualization: quads=${hDeep.quads}`)
  const deepText = readText(handle, hDeep)
  assert(/Satır 1[0-9]{4}/.test(deepText), `expected 10,000+ row indicator visible, got tail: ${deepText.slice(-80)}`)

  console.log('ALL WASM INTEGRATION CHECKS PASSED:', {
    imports: 0,
    wasmBytes: bytes.length,
    xlsxBytes: xlsxBytes.length,
    initialQuads: h0.quads,
    deepRowQuads: hDeep.quads,
    importedRows,
  })
} finally {
  e.blood_free(hdrPtr, HEADER_BYTES)
  e.close_surface(handle)
}
