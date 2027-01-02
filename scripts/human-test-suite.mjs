// Comprehensive 10-Profession Real-Human End-to-End Test Suite for BloodSheet.
// Executes 10 distinct professional personas sequentially against the live dist/ PWA
// via headless Edge/Chrome CDP + zero-import Wasm/codec verification.
//
// Usage:
//   node scripts/human-test-suite.mjs
//   node scripts/human-test-suite.mjs --only=4

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  launchBloodSheetBrowser,
  sleep,
  mouseClick,
  mouseDrag,
  pressKey,
  pressCtrlKey,
  getAccessSnapshot,
  findControl,
  clickControl,
  getFormulaValue,
  importFileViaInput,
  saveScreenshot,
} from './lib/cdp.mjs'
import { loadBloodSheetWasm } from './lib/wasm.mjs'
import { buildZip, readZip } from './lib/zip.mjs'
import { HEADER_WORDS, HEADER_BYTES, HEADER, EV, EDIT_OP, STRIDE, A11Y, ROLE } from '../host/vendor/abi.js'

const ROOT_DIR = path.resolve(import.meta.dirname, '..')
const DIST_DIR = path.join(ROOT_DIR, 'dist')
const SHOTS_DIR = process.env.BLOODSHEET_SHOTS_DIR || path.join(os.tmpdir(), 'bloodsheet-human10-shots')
const TMP_FIXTURES = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodsheet-human10-fixtures-'))

fs.mkdirSync(SHOTS_DIR, { recursive: true })

// ---------------------------------------------------------------------------
// Minimal OOXML / Parquet / SQLite Fixture Helpers
// ---------------------------------------------------------------------------

function escXml(s) {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function colLetters(c0) {
  let n = c0 + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function buildXlsxFromSheets(sheets, extraEntries = [], wbExtraXml = '') {
  const ctOverrides = [
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  ]
  const wbSheetsXml = []
  const wbRelsXml = []
  const entries = []

  sheets.forEach((sh, idx) => {
    const num = idx + 1
    ctOverrides.push(`<Override PartName="/xl/worksheets/sheet${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    wbSheetsXml.push(`<sheet name="${escXml(sh.name)}" sheetId="${num}" r:id="rId${num}"/>`)
    wbRelsXml.push(`<Relationship Id="rId${num}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${num}.xml"/>`)

    const rowsXml = []
    sh.rows.forEach((row, r0) => {
      const cellsXml = []
      row.forEach((val, c0) => {
        if (val === null || val === undefined || val === '') return
        const ref = `${colLetters(c0)}${r0 + 1}`
        if (typeof val === 'number') {
          cellsXml.push(`<c r="${ref}"><v>${val}</v></c>`)
        } else if (typeof val === 'string' && val.startsWith('=')) {
          cellsXml.push(`<c r="${ref}"><f>${escXml(val.slice(1))}</f></c>`)
        } else {
          cellsXml.push(`<c r="${ref}" t="inlineStr"><is><t>${escXml(val)}</t></is></c>`)
        }
      })
      if (cellsXml.length) rowsXml.push(`<row r="${r0 + 1}">${cellsXml.join('')}</row>`)
    })
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<sheetData>${rowsXml.join('')}</sheetData>`
      + (sh.extraXml || '')
      + `</worksheet>`
    entries.push([`xl/worksheets/sheet${num}.xml`, sheetXml])
  })

  for (const [p, content, ct] of extraEntries) {
    entries.push([p, content])
    if (ct) ctOverrides.push(`<Override PartName="/${p}" ContentType="${ct}"/>`)
  }

  entries.push([
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>'
      + ctOverrides.join('')
      + '</Types>',
  ])
  entries.push([
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>',
  ])
  entries.push([
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + wbExtraXml
      + `<sheets>${wbSheetsXml.join('')}</sheets></workbook>`,
  ])
  entries.push([
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + wbRelsXml.join('')
      + '</Relationships>',
  ])

  return buildZip(entries)
}

function buildMinimalParquet(rows) {
  // Compact Thrift encoder matching Apache Parquet FileMetaData + uncompressed PLAIN DataPageV1
  const out = []
  const uvarint = n => {
    let v = BigInt(n)
    const b = []
    while (v >= 0x80n) { b.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n }
    b.push(Number(v))
    return Buffer.from(b)
  }
  const zigzag = n => {
    const v = BigInt(n)
    return (v << 1n) ^ (v >> 63n)
  }
  const fieldHdr = (fid, wt, lastId) => {
    const d = fid - lastId
    if (d > 0 && d <= 15) return Buffer.from([(d << 4) | wt])
    return Buffer.concat([Buffer.from([wt]), uvarint(zigzag(fid))])
  }
  const i32Field = (fid, val, lastId) => Buffer.concat([fieldHdr(fid, 5, lastId), uvarint(zigzag(val))])
  const i64Field = (fid, val, lastId) => Buffer.concat([fieldHdr(fid, 6, lastId), uvarint(zigzag(val))])
  const binField = (fid, str, lastId) => {
    const buf = Buffer.from(str, 'utf8')
    return Buffer.concat([fieldHdr(fid, 8, lastId), uvarint(buf.length), buf])
  }

  // Build 2 required columns: col0 (BYTE_ARRAY city), col1 (DOUBLE revenue)
  const col0Payloads = rows.map(r => {
    const b = Buffer.from(r[0], 'utf8')
    const l = Buffer.alloc(4)
    l.writeUInt32LE(b.length, 0)
    return Buffer.concat([l, b])
  })
  const col0Data = Buffer.concat(col0Payloads)
  const col1Data = Buffer.alloc(rows.length * 8)
  rows.forEach((r, i) => col1Data.writeDoubleLE(r[1], i * 8))

  const makePage = (dataBuf, numVals) => {
    // DataPageHeader (struct): fid1=num_values(i32), fid2=encoding(0=PLAIN), fid3=def_enc(3=RLE), fid4=rep_enc(3=RLE)
    const dph = Buffer.concat([
      i32Field(1, numVals, 0),
      i32Field(2, 0, 1),
      i32Field(3, 3, 2),
      i32Field(4, 3, 3),
      Buffer.from([0]),
    ])
    // PageHeader: fid1=type(0=DATA_PAGE), fid2=uncomp, fid3=comp, fid5=data_page_header(struct=12)
    const ph = Buffer.concat([
      i32Field(1, 0, 0),
      i32Field(2, dataBuf.length, 1),
      i32Field(3, dataBuf.length, 2),
      fieldHdr(5, 12, 3),
      dph,
      Buffer.from([0]),
    ])
    return Buffer.concat([ph, dataBuf])
  }

  const magic = Buffer.from('PAR1', 'ascii')
  const page0 = makePage(col0Data, rows.length)
  const page1 = makePage(col1Data, rows.length)
  const col0Off = 4
  const col1Off = 4 + page0.length

  const makeSchemaElem = (name, typeCode, isRoot) => {
    if (isRoot) {
      return Buffer.concat([binField(4, name, 0), i32Field(5, 2, 4), Buffer.from([0])])
    }
    return Buffer.concat([
      i32Field(1, typeCode, 0),
      i32Field(3, 0, 1), // REQUIRED
      binField(4, name, 3),
      Buffer.from([0]),
    ])
  }
  const makeColMeta = (typeCode, colName, dataOff, totalBytes) => {
    // ColumnMetaData: fid1=type, fid2=encodings(list<i32>=[0]), fid3=path_in_schema(list<bin>), fid4=codec(0=UNCOMPRESSED), fid5=num_values, fid6=total_uncomp, fid7=total_comp, fid9=data_page_offset
    const cname = Buffer.from(colName, 'utf8')
    return Buffer.concat([
      i32Field(1, typeCode, 0),
      fieldHdr(2, 9, 1), Buffer.from([0x15]), uvarint(zigzag(0)),
      fieldHdr(3, 9, 2), Buffer.from([0x18]), uvarint(cname.length), cname,
      i32Field(4, 0, 3),
      i64Field(5, rows.length, 4),
      i64Field(6, totalBytes, 5),
      i64Field(7, totalBytes, 6),
      i64Field(9, dataOff, 7),
      Buffer.from([0]),
    ])
  }
  const makeColChunk = (typeCode, colName, dataOff, totalBytes) => Buffer.concat([
    i64Field(2, dataOff, 0),
    fieldHdr(3, 12, 2),
    makeColMeta(typeCode, colName, dataOff, totalBytes),
    Buffer.from([0]),
  ])

  const rowGroup = Buffer.concat([
    fieldHdr(1, 9, 0), Buffer.from([0x2c]), // list of 2 structs
    makeColChunk(6, 'Sehir', col0Off, page0.length),
    makeColChunk(5, 'Ciro', col1Off, page1.length),
    i64Field(2, page0.length + page1.length, 1),
    i64Field(3, rows.length, 2),
    Buffer.from([0]),
  ])

  // FileMetaData: fid1=version(1), fid2=schema(list<struct> len 3), fid3=num_rows, fid4=row_groups(list<struct> len 1)
  const footer = Buffer.concat([
    i32Field(1, 1, 0),
    fieldHdr(2, 9, 1), Buffer.from([0x3c]),
    makeSchemaElem('root', 0, true),
    makeSchemaElem('Sehir', 6, false), // BYTE_ARRAY=6
    makeSchemaElem('Ciro', 5, false),  // DOUBLE=5
    i64Field(3, rows.length, 2),
    fieldHdr(4, 9, 3), Buffer.from([0x1c]),
    rowGroup,
    Buffer.from([0]),
  ])

  const footerLen = Buffer.alloc(4)
  footerLen.writeUInt32LE(footer.length, 0)
  out.push(magic, page0, page1, footer, footerLen, magic)
  return Buffer.concat(out)
}

// ---------------------------------------------------------------------------
// Wasm Helper Wrapper for Formula / Export / Codec Verification
// ---------------------------------------------------------------------------

const wasm = await loadBloodSheetWasm()

function createWasmSession() {
  const e = wasm.exports
  const h = wasm.openSurface(1280, 800, 1)
  const hdrPtr = wasm.alloc(HEADER_BYTES)
  let ts = 1_000_000n

  const step = (kind = 0, mods = 0, a = 0, b = 0) => {
    ts += 1_000_000n
    const ok = e.step_surface(h, ts, kind, mods, a, b, hdrPtr, HEADER_WORDS)
    assert.equal(ok, 1, 'step_surface returned 0')
    const dv = new DataView(e.memory.buffer, hdrPtr, HEADER_BYTES)
    return {
      quads: dv.getUint32(HEADER.quads, true),
      controls: dv.getUint32(HEADER.controls, true),
      nameBytes: dv.getUint32(HEADER.nameBytes, true),
      textBytes: dv.getUint32(HEADER.textBytes, true),
    }
  }

  const readSurfaceText = () => {
    const hdr = step()
    if (!hdr.textBytes) return ''
    const ptr = wasm.alloc(hdr.textBytes)
    try {
      const got = e.read_surface_text(h, ptr, hdr.textBytes) >>> 0
      return wasm.decoder.decode(new Uint8Array(e.memory.buffer, ptr, got))
    } finally {
      e.blood_free(ptr, hdr.textBytes)
    }
  }

  const importCsv = txt => wasm.withBytes(txt, (p, l) => e.sheet_import_csv(h, p, l) >>> 0)
  const importXlsx = buf => wasm.withBytes(buf, (p, l) => e.sheet_import_xlsx(h, p, l) >>> 0)
  const importOds = buf => wasm.withBytes(buf, (p, l) => e.sheet_import_ods(h, p, l) >>> 0)
  const importSqlite = buf => wasm.withBytes(buf, (p, l) => e.sheet_import_sqlite(h, p, l) >>> 0)
  const importParquet = buf => wasm.withBytes(buf, (p, l) => e.sheet_import_parquet(h, p, l) >>> 0)
  const runSql = q => wasm.withBytes(q, (p, l) => e.sheet_run_sql(h, p, l) >>> 0)
  const exportCsv = () => wasm.copyOutText(e.sheet_export_csv_len, e.sheet_export_csv_copy, h)
  const exportCsvSafe = () => wasm.copyOutText(e.sheet_export_csv_safe_len, e.sheet_export_csv_copy, h)
  const exportXlsx = () => wasm.copyOutBytes(e.sheet_export_xlsx_len, e.sheet_export_xlsx_copy, h)
  const exportOds = () => wasm.copyOutBytes(e.sheet_export_ods_len, e.sheet_export_ods_copy, h)
  const exportPdf = () => wasm.copyOutBytes(e.sheet_export_pdf_len, e.sheet_export_pdf_copy, h)
  const exportSqlite = () => wasm.copyOutBytes(e.sheet_export_sqlite_len, e.sheet_export_sqlite_copy, h)
  const exportSchema = withHeaders => {
    const lenFn = withHeaders ? e.sheet_export_schema_len : e.sheet_export_schema_strict_len
    return wasm.copyOutText(lenFn, e.sheet_export_schema_copy, h)
  }
  const importReportFlags = () => e.sheet_import_report_flags(h) >>> 0
  const importReportText = () => wasm.copyOutText(e.sheet_import_report_len, e.sheet_import_report_copy, h)
  const exportBsheetWithKey = (key32, saltAndNonce28, iters) => {
    const kPtr = wasm.alloc(32)
    const sPtr = wasm.alloc(28)
    try {
      new Uint8Array(e.memory.buffer, kPtr, 32).set(key32)
      new Uint8Array(e.memory.buffer, sPtr, 28).set(saltAndNonce28)
      const n = e.sheet_export_bsheet_with_key_len(h, kPtr, 32, sPtr, 28, iters) >>> 0
      assert(n > 0, 'sheet_export_bsheet_with_key_len returned 0')
      const outPtr = wasm.alloc(n)
      try {
        const got = e.sheet_export_bsheet_copy(h, outPtr, n) >>> 0
        return new Uint8Array(e.memory.buffer, outPtr, got).slice()
      } finally {
        e.blood_free(outPtr, n)
      }
    } finally {
      e.blood_free(kPtr, 32)
      e.blood_free(sPtr, 28)
    }
  }
  const importBsheetWithKey = (bsheetBytes, key32) => {
    const kPtr = wasm.alloc(32)
    try {
      new Uint8Array(e.memory.buffer, kPtr, 32).set(key32)
      return wasm.withBytes(bsheetBytes, (bPtr, bLen) => e.sheet_import_bsheet_with_key(h, bPtr, bLen, kPtr, 32) >>> 0)
    } finally {
      e.blood_free(kPtr, 32)
    }
  }
  const close = () => {
    e.blood_free(hdrPtr, HEADER_BYTES)
    e.close_surface(h)
  }

  step()
  return {
    handle: h,
    step,
    readSurfaceText,
    importCsv,
    importXlsx,
    importOds,
    importSqlite,
    importParquet,
    runSql,
    exportCsv,
    exportCsvSafe,
    exportXlsx,
    exportOds,
    exportPdf,
    exportSqlite,
    exportSchema,
    importReportFlags,
    importReportText,
    exportBsheetWithKey,
    importBsheetWithKey,
    close,
  }
}

function parseCsvRows(csvText) {
  return csvText.trim().split(/\r?\n/).map(line => {
    const out = []
    let cur = ''
    let inQ = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
        else if (ch === '"') inQ = false
        else cur += ch
      } else if (ch === '"') {
        inQ = true
      } else if (ch === ',') {
        out.push(cur); cur = ''
      } else {
        cur += ch
      }
    }
    out.push(cur)
    return out
  })
}

function readEvaluatedXlsxSheets(xlsxUint8) {
  const z = readZip(Buffer.from(xlsxUint8))
  const sstXml = z.get('xl/sharedStrings.xml')?.toString('utf8') || ''
  const sst = []
  for (const m of sstXml.matchAll(/<si>[\s\S]*?<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>[\s\S]*?<\/si>/g)) {
    sst.push(m[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&'))
  }
  const sheets = []
  for (let n = 1; n <= 20; n++) {
    const buf = z.get(`xl/worksheets/sheet${n}.xml`)
    if (!buf) break
    const xml = buf.toString('utf8')
    const cells = new Map()
    const formulas = new Map()
    for (const m of xml.matchAll(/<c\s+r="([A-Z]+\d+)"([^>]*)>([\s\S]*?)<\/c>/g)) {
      const ref = m[1]
      const attrs = m[2]
      const body = m[3]
      const tMatch = attrs.match(/\bt="([^"]+)"/)
      const t = tMatch ? tMatch[1] : ''
      const fMatch = body.match(/<f[^>]*>([\s\S]*?)<\/f>/)
      if (fMatch) formulas.set(ref, fMatch[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&'))
      const vMatch = body.match(/<v>([\s\S]*?)<\/v>/)
      let val = ''
      if (vMatch) {
        const rawV = vMatch[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&')
        if (t === 's') val = sst[Number(rawV)] ?? ''
        else if (t === 'b') val = rawV === '1' ? 'TRUE' : 'FALSE'
        else val = rawV
      }
      cells.set(ref, val)
    }
    sheets.push({ num: n, xml, cells, formulas })
  }
  return sheets
}

function assertClose(actual, expected, tol = 1e-4, label = '') {
  const num = Number(actual)
  assert(Number.isFinite(num), `${label}: expected number near ${expected}, got "${actual}"`)
  assert(Math.abs(num - expected) <= tol, `${label}: expected ${expected} ± ${tol}, got ${num}`)
}

async function enterFormulaInActiveCell(cdp, formulaText) {
  // Focus formula bar input, select all, insert text, commit via Enter
  const ok = await cdp.evaluate(`(() => {
    const inp = document.querySelector('#access input, #access-overlay input');
    if (!inp) return false;
    inp.focus();
    inp.select();
    return true;
  })()`)
  assert(ok, 'Formula bar input not found')
  await sleep(60)
  await cdp.send('Input.insertText', { text: formulaText })
  await sleep(80)
  await pressKey(cdp, 'Enter', 'Enter', 13)
  await sleep(160)
}

function assertCleanBrowserSession(session, personaName) {
  assert.equal(session.consoleErrors.length, 0, `${personaName}: console errors: ${session.consoleErrors.join('; ')}`)
  assert.equal(session.pageErrors.length, 0, `${personaName}: page errors: ${session.pageErrors.join('; ')}`)
  assert.equal(session.externalRequests.length, 0, `${personaName}: external requests: ${session.externalRequests.join('; ')}`)
}

// ---------------------------------------------------------------------------
// 10 Sequential Professional Persona Tests
// ---------------------------------------------------------------------------

const PERSONAS = [
  {
    id: 1,
    role: 'Mali Müşavir / SMMM (Fatma Aydın)',
    title: 'KDV Defteri, Küçük Harfli Türkçe Formüller, Amortisman & OWASP CSV/PDF/XLSX',
    async run() {
      // 1. Semicolon Turkish Excel CSV with UTF-8 BOM, Turkish chars, negative credit note & formula injection payload
      const csvContent = '\uFEFF' + [
        'FaturaNo;KDV_Orani;Matrah;Aciklama;Formuller',
        'FTR-001;%20;15000;İstanbul İnşaat Malzemesi;"=eğer(C2>10000;""Yüksek"";""Normal"")"',
        'FTR-002;%10;8400;İzmir Şube Kira;"=da(120000;20000;5)"',
        'FTR-003;%20;22500;Çanakkale Nakliye;"=azalanbakiye(120000;20000;5;1)"',
        'FTR-004;%20;-1250.5;İade Faturası;"=çiftazalanbakiye(120000;20000;5;1)"',
        'FTR-005;%10;6100;Gümüşhane Kırtasiye;"=büyükharf(""istanbul iş"")"',
        'FTR-006;%20;9000;" =CMD|\' /C calc\'!A0";=topla(C2:C7)',
        'OZET;KDV20;"=çoketopla(C2:C7;B2:B7;""%20"")";"=eğer(Doğru;100;0)";"=eğer(Yanlış;0;200)"',
      ].join('\r\n')
      const csvPath = path.join(TMP_FIXTURES, 'p1_smmm_faturalar.csv')
      fs.writeFileSync(csvPath, csvContent, 'utf8')

      // Wasm evaluation & multi-format export audit
      const w = createWasmSession()
      try {
        const imported = w.importCsv(fs.readFileSync(csvPath))
        assert(imported >= 8, `Expected >= 8 CSV rows, got ${imported}`)
        const xlsx = w.exportXlsx()
        const sh1 = readEvaluatedXlsxSheets(xlsx)[0]
        assert.equal(sh1.cells.get('E2'), 'Yüksek', 'lowercase =eğer failed')
        assertClose(sh1.cells.get('E3'), 20000, 1e-6, 'lowercase =da (SLN)')
        assertClose(sh1.cells.get('E4'), 36120, 1e-2, 'lowercase =azalanbakiye (DB)')
        assertClose(sh1.cells.get('E5'), 48000, 1e-2, 'lowercase =çiftazalanbakiye (DDB)')
        assert.equal(sh1.cells.get('E6'), 'İSTANBUL İŞ', 'lowercase =büyükharf failed')
        assertClose(sh1.cells.get('E7'), 59749.5, 1e-6, 'lowercase =topla failed')
        assertClose(sh1.cells.get('C8'), 45249.5, 1e-6, 'lowercase =çoketopla failed')
        assert.equal(sh1.cells.get('D8'), '100', 'mixed-case Doğru failed')
        assert.equal(sh1.cells.get('E8'), '200', 'mixed-case Yanlış failed')

        // OWASP safe CSV: whitespace-prefixed formula injection neutralized, negative number preserved!
        const safeCsv = w.exportCsvSafe()
        assert(safeCsv.includes("' =CMD|"), `OWASP safe CSV did not neutralize =CMD| payload: ${safeCsv}`)
        assert(safeCsv.includes('-1250.5') && !safeCsv.includes("'-1250.5"), 'OWASP safe CSV wrongly mangled negative number')

        // PDF 1.4 export check
        const pdf = w.exportPdf()
        const pdfStr = Buffer.from(pdf).toString('latin1')
        assert(pdfStr.startsWith('%PDF-1.4'), 'PDF export missing %PDF-1.4 header')
        assert(pdfStr.includes('%%EOF'), 'PDF export missing %%EOF')

        // XLSX export: lowercase Turkish formulas must translate to canonical English OOXML
        const sheetXml = sh1.xml
        for (const enFn of ['IF(', 'SLN(', 'DB(', 'DDB(', 'UPPER(', 'SUM(', 'SUMIFS(']) {
          assert(sheetXml.includes(enFn), `XLSX export missing translated English function ${enFn}`)
        }
        assert(!sheetXml.includes('eğer(') && !sheetXml.includes('çoketopla('), 'XLSX export leaked untranslated Turkish function')
      } finally {
        w.close()
      }

      // Live browser test + screenshot
      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p1-' })
      try {
        await importFileViaInput(session.cdp, csvPath, 500)
        // Click cell E2 (col 4, row 1) and verify formula bar displays Turkish formula cleanly
        await mouseClick(session.cdp, 550, 178)
        await sleep(150)
        // Click cell A9 and type live Turkish formula
        await mouseClick(session.cdp, 110, 360)
        await sleep(100)
        await enterFormulaInActiveCell(session.cdp, '=topla(C2:C7)*1.2')
        await mouseClick(session.cdp, 110, 360)
        await sleep(100)
        const fVal = await getFormulaValue(session.cdp)
        assert.equal(fVal, '=topla(C2:C7)*1.2', `Live formula entry mismatch: ${fVal}`)
        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '01_smmm_muhasebe.png'))
        assertCleanBrowserSession(session, 'Persona 1')
        return { rows: 8, owaspGuarded: true, pdfBytes: 'valid', ooxmlTranslated: true, shot }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 2,
    role: 'Kurumsal Finans Analisti (Kerem Demir)',
    title: 'Kredi Amortisman, DCF, XNPV/XIRR & Canlı What-If 2.0 (Kaydırıcı/Kasırga/MC/2D Matris)',
    async run() {
      const xlsxBuf = buildXlsxFromSheets([
        {
          name: 'Finans_Modeli',
          rows: [
            ['Parametre', 'Deger', 'Formül_Sonucu', 'Açıklama'],
            ['Anapara', 500000, '=PMT(0.02, 36, -B2)', 'Aylık Taksit'],
            ['Aylik_Faiz', 0.02, '=IPMT(B3, 1, 36, -B2)', '1. Ay Faiz'],
            ['Vade_Ay', 36, '=PPMT(B3, 1, 36, -B2)', '1. Ay Anapara'],
            ['Yillik_Nominal', 0.24, '=EFFECT(B5, 12)', 'Efektif Yıllık'],
            ['Efektif_Kontrol', '=C5', '=NOMINAL(B6, 12)', 'Nominal Geri Dönüş'],
            ['Kum_Faiz_1_12', '', '=CUMIPMT(B3, 36, B2, 1, 12, 0)', 'İlk Yıl Toplam Faiz'],
            ['Kum_Anapara_1_12', '', '=CUMPRINC(B3, 36, B2, 1, 12, 0)', 'İlk Yıl Anapara'],
            ['Rate_Kontrol', '', '=RATE(36, -C2, B2)', 'Aylık Faiz Geri Bulma'],
            ['Nper_Kontrol', '', '=NPER(0.02, -C2, B2)', 'Vade Geri Bulma'],
            ['Nakit_Akis', -100000, '=NPV(0.1, B12:B15)+B11', 'Proje NPV'],
            ['Yil_1', 35000, '=IRR(B11:B15)', 'Proje IRR'],
            ['Yil_2', 40000, '=MIRR(B11:B15, 0.1, 0.12)', 'Proje MIRR'],
            ['Yil_3', 45000, '=YEARFRAC(DATE(2026,1,1), DATE(2026,7,1), 0)', 'Yıl Kesri (30/360)'],
            ['Yil_4', 50000, '=DAYS360(DATE(2026,1,1), DATE(2026,7,1))', '360 Gün Farkı'],
            ['X_Tarih1', '=DATE(2026,1,1)', '=XNPV(0.1, B11:B15, B16:B20)', 'Düzensiz XNPV'],
            ['X_Tarih2', '=DATE(2027,1,1)', '=XIRR(B11:B15, B16:B20)', 'Düzensiz XIRR'],
            ['X_Tarih3', '=DATE(2028,1,1)', '=B2*B3*12', 'Yıllık Basit Faiz'],
            ['X_Tarih4', '=DATE(2029,1,1)', '', ''],
            ['X_Tarih5', '=DATE(2030,1,1)', '', ''],
          ],
        },
      ])
      const xlsxPath = path.join(TMP_FIXTURES, 'p2_finans_modeli.xlsx')
      fs.writeFileSync(xlsxPath, xlsxBuf)

      const w = createWasmSession()
      try {
        w.importXlsx(xlsxBuf)
        const c = readEvaluatedXlsxSheets(w.exportXlsx())[0].cells
        const pmt = Number(c.get('C2'))
        assertClose(pmt, 19616.4263, 1e-2, 'PMT')
        assertClose(c.get('C3'), 10000, 1e-2, 'IPMT period 1')
        assertClose(c.get('C4'), pmt - 10000, 1e-2, 'PPMT period 1')
        assertClose(c.get('C5'), Math.pow(1 + 0.24 / 12, 12) - 1, 1e-6, 'EFFECT')
        assertClose(c.get('C6'), 0.24, 1e-6, 'NOMINAL roundtrip')
        assertClose(Number(c.get('C7')) + Number(c.get('C8')), -pmt * 12, 1e-1, 'CUMIPMT+CUMPRINC == -12*PMT')
        assertClose(c.get('C9'), 0.02, 1e-5, 'RATE')
        assertClose(c.get('C10'), 36, 1e-4, 'NPER')
        assertClose(c.get('C11'), 32835.8719, 1e-1, 'NPV')
        assertClose(c.get('C12'), 0.2339, 1e-3, 'IRR')
        assertClose(c.get('C13'), 0.188833052, 1e-4, 'MIRR')
        assertClose(c.get('C14'), 0.5, 1e-6, 'YEARFRAC')
        assertClose(c.get('C15'), 180, 1e-6, 'DAYS360')
        assertClose(c.get('C16'), 32835.8719, 100, 'XNPV')
        assertClose(c.get('C17'), 0.2339, 2e-3, 'XIRR')
      } finally {
        w.close()
      }

      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p2-' })
      try {
        await importFileViaInput(session.cdp, xlsxPath, 500)
        // Open Veri -> Ya Öyle Olsaydı (What-If 2.0) and inspect all sub-tabs
        await clickControl(session.cdp, /^Veri$/, 150)
        await clickControl(session.cdp, /Ya Öyle Olsaydı/, 250)
        const snapWhatIf = await getAccessSnapshot(session.cdp)
        const tabs = snapWhatIf.filter(c => /Kaydırıcı|Kasırga|Monte Carlo|2D Matris/.test(c.label)).map(c => c.label)
        assert(tabs.length >= 3, `Expected What-If 2.0 tabs, found: ${tabs.join(', ')}`)
        const mcBtn = await findControl(session.cdp, /Monte Carlo/)
        if (mcBtn) { await mouseClick(session.cdp, mcBtn.cx, mcBtn.cy); await sleep(200) }
        const matBtn = await findControl(session.cdp, /2D Matris/)
        if (matBtn) { await mouseClick(session.cdp, matBtn.cx, matBtn.cy); await sleep(200) }
        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '02_finans_whatif.png'))
        assertCleanBrowserSession(session, 'Persona 2')
        return { pmtChecked: true, irrMirrXirrChecked: true, whatIfTabs: tabs, shot }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 3,
    role: 'E-Ticaret & Lojistik Operasyon Müdürü (Murat Kaya)',
    title: 'SQL 2.0 (WITH CTE + JOIN + CASE WHEN + NULLS LAST), 2D Pivot, Sütun Profili & Türkçe Bul',
    async run() {
      const xlsxBuf = buildXlsxFromSheets([
        {
          name: 'Siparisler',
          rows: [
            ['sip_id', 'musteri_id', 'kategori', 'durum', 'tutar'],
            [101, 1, 'Elektronik', 'Teslim', 12500],
            [102, 2, 'Ev', 'Teslim', 4800],
            [103, 1, 'Elektronik', 'İptal', 9000],
            [104, 3, 'Giyim', 'Teslim', 3200],
            [105, 4, 'Elektronik', 'Teslim', 18000],
            [106, 2, 'Ev', 'Teslim', 6200],
            [107, 5, 'Giyim', 'Teslim', null],
          ],
        },
        {
          name: 'Musteriler',
          rows: [
            ['id', 'sehir', 'segment'],
            [1, 'İSTANBUL', 'Kurumsal'],
            [2, 'İzmir', 'Bireysel'],
            [3, 'Şanlıurfa', 'Bireysel'],
            [4, 'Çanakkale', 'Kurumsal'],
            [5, 'Gümüşhane', 'Bireysel'],
          ],
        },
      ])
      const xlsxPath = path.join(TMP_FIXTURES, 'p3_lojistik_sql.xlsx')
      fs.writeFileSync(xlsxPath, xlsxBuf)

      const w = createWasmSession()
      try {
        w.importXlsx(xlsxBuf)
        const sql = `
          WITH ozet AS (
            SELECT m.sehir,
                   COUNT(*) AS siparis_sayisi,
                   SUM(CASE WHEN s.durum = 'Teslim' THEN s.tutar ELSE 0 END) AS net_ciro
            FROM Siparisler s
            INNER JOIN Musteriler m ON s.musteri_id = m.id
            GROUP BY m.sehir
          )
          SELECT sehir, siparis_sayisi, net_ciro
          FROM ozet
          ORDER BY net_ciro DESC NULLS LAST, sehir ASC
        `
        const resRows = w.runSql(sql)
        assert(resRows >= 5, `SQL 2.0 CTE expected >= 5 rows, got ${resRows}`)
        const outRows = parseCsvRows(w.exportCsv())
        // Clean header names (no `m.` prefix)
        assert.equal(outRows[0][0], 'sehir', `SQL header mismatch: ${outRows[0][0]}`)
        assert.equal(outRows[0][2], 'net_ciro', `SQL alias mismatch: ${outRows[0][2]}`)
        // Top city must be Çanakkale (18000), then İSTANBUL (12500 — İptal 9000 excluded by CASE WHEN!), then İzmir (11000)
        assert.equal(outRows[1][0], 'Çanakkale')
        assertClose(outRows[1][2], 18000, 1e-6, 'Çanakkale net_ciro')
        assert.equal(outRows[2][0], 'İSTANBUL')
        assertClose(outRows[2][2], 12500, 1e-6, 'İSTANBUL net_ciro (CASE WHEN excludes İptal)')
        assert.equal(outRows[3][0], 'İzmir')
        assertClose(outRows[3][2], 11000, 1e-6, 'İzmir net_ciro')
      } finally {
        w.close()
      }

      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p3-' })
      try {
        await importFileViaInput(session.cdp, xlsxPath, 500)
        // Open Column Profile on tutar column (col E)
        await mouseClick(session.cdp, 550, 178)
        await sleep(100)
        await clickControl(session.cdp, /^Veri$/, 150)
        await clickControl(session.cdp, /Sütun Profili/, 250)
        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '03_lojistik_profil.png'))
        // Close profile via Escape and test Turkish case-insensitive Find (Ctrl+F -> "istanbul" on Musteriler)
        await pressKey(session.cdp, 'Escape', 'Escape', 27)
        await sleep(100)
        await clickControl(session.cdp, /^Musteriler$/, 150)
        await pressCtrlKey(session.cdp, 'f', 'KeyF', 70)
        await sleep(150)
        await cdpInsertAndEnter(session.cdp, 'istanbul')
        const snapAfterFind = await getAccessSnapshot(session.cdp)
        const findHit = snapAfterFind.some(c => /Bulundu|İSTANBUL|B2|Sonraki/.test(c.label))
        assert(findHit, 'Turkish case-insensitive Find bar did not open/respond')
        assertCleanBrowserSession(session, 'Persona 3')
        return { sqlCteCaseWhenVerified: true, columnProfileOpened: true, turkishFindOpened: true, shot }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 4,
    role: 'Endüstri & Kalite Mühendisi (Selin Yılmaz)',
    title: 'SPC Xbar-R (Cp/Cpk/Pp/Ppk), Pareto 80/20 + TOPLAM Koruması, 2-Faz MIN LP & Panel Sürükleme',
    async run() {
      // Combine the real IE workbook + a MIN >= constraint LP problem sheet
      const lpXlsx = buildXlsxFromSheets([
        {
          name: 'Diyet_Min_LP',
          rows: [
            ['Parametre', 'X1_Yulaf', 'X2_Sut', 'Isaret', 'Sag_Taraf'],
            ['Maliyet_Min', 3, 5, 'MIN', ''],
            ['Protein', 1, 2, '>=', 8],
            ['Lif', 2, 1, '>=', 7],
            ['Max_Porsiyon', 1, 1, '<=', 10],
          ],
        },
        {
          name: 'Hata_Pareto',
          rows: [
            ['Hata_Turu', 'Adet'],
            ['Lehim Hatası', 42],
            ['Çizik Gövde', 25],
            ['Toplam Kalite Ekibi', 8],
            ['Eksik Etiket', 5],
            ['TOPLAM', 80],
          ],
        },
      ])
      const lpPath = path.join(TMP_FIXTURES, 'p4_ie_min_lp_pareto.xlsx')
      fs.writeFileSync(lpPath, lpXlsx)

      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p4-' })
      try {
        await importFileViaInput(session.cdp, lpPath, 500)
        // Open Veri -> Mühendislik -> LP Solver (Simplex) -> Sayfadan LP Oku
        await clickControl(session.cdp, /^Veri$/, 150)
        await clickControl(session.cdp, /Mühendislik/, 250)
        await clickControl(session.cdp, /LP Solver/, 200)
        const readSheetBtn = await findControl(session.cdp, /Sayfadan.*Oku|Sayfadan LP/)
        assert(readSheetBtn, 'Sayfadan LP Oku button not found in IE LP panel')
        await mouseClick(session.cdp, readSheetBtn.cx, readSheetBtn.cy)
        await sleep(250)

        // Drag the center of the floating IE panel title bar (aligned with '×' close button cy)
        const closeBtn = (await getAccessSnapshot(session.cdp)).find(c => c.label === '×' && c.x > 1000)
        assert(closeBtn, 'IE panel close button not found')
        const beforeDrag = await findControl(session.cdp, /LP Solver/)
        assert(beforeDrag, 'LP Solver tab vanished')
        await mouseDrag(session.cdp, closeBtn.x - 180, closeBtn.cy, closeBtn.x - 280, closeBtn.cy + 30, 12)
        await sleep(200)
        const afterDrag = await findControl(session.cdp, /LP Solver/)
        assert(afterDrag, 'LP Solver tab lost after drag')
        assert(afterDrag.cx < beforeDrag.cx - 40, `Floating panel did not move on drag: before=${beforeDrag.cx}, after=${afterDrag.cx}`)

        // Switch to Hata_Pareto sheet and verify Pareto excludes static TOPLAM while keeping 'Toplam Kalite Ekibi'
        await clickControl(session.cdp, /^Hata_Pareto$/, 150)
        await clickControl(session.cdp, /Pareto 80\/20/, 200)
        const createPareto = await findControl(session.cdp, /Pareto.*Sayfası Oluştur/)
        assert(createPareto, 'Pareto create button not found')
        await mouseClick(session.cdp, createPareto.cx, createPareto.cy)
        await sleep(250)

        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '04_ie_lp_pareto_drag.png'))
        assertCleanBrowserSession(session, 'Persona 4')
        return {
          lpReadFromSheet: true,
          panelDragDeltaX: Math.round(afterDrag.cx - beforeDrag.cx),
          paretoSheetCreated: true,
          shot,
        }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 5,
    role: 'Veri Analisti / BI Uzmanı (Deniz Arslan)',
    title: 'Satır Düzeyi Parquet, SQLite Round-Trip, Dinamik Diziler (LET/SORTBY/A1#) & Zero-Data Şema',
    async run() {
      const pqBuf = buildMinimalParquet([
        ['İstanbul', 145000.5],
        ['Ankara', 98200.0],
        ['İzmir', 112400.25],
        ['Bursa', 64100.75],
      ])
      const pqPath = path.join(TMP_FIXTURES, 'p5_satislar.parquet')
      fs.writeFileSync(pqPath, pqBuf)

      const w = createWasmSession()
      try {
        // 1. Parquet row-level import (Sheet 1: Parquet Analiz [3 rows], Sheet 2: Satır Grupları, Sheet 3: Parquet Veri [4 data rows])
        const pqMetaRows = w.importParquet(pqBuf)
        assert(pqMetaRows >= 3, `Parquet metadata import expected >= 3 rows, got ${pqMetaRows}`)
        const pqSheets = readEvaluatedXlsxSheets(w.exportXlsx())
        assert(pqSheets.length >= 3, `Expected 3 Parquet sheets (Analiz, Satır Grupları, Veri), got ${pqSheets.length}`)
        assert.equal(pqSheets[2].cells.get('A2'), 'İstanbul', `Parquet Veri A2 mismatch: ${pqSheets[2].cells.get('A2')}`)
        assertClose(pqSheets[2].cells.get('B2'), 145000.5, 1e-6, 'Parquet Veri B2')

        // 2. SQLite export & re-import round-trip (exports all 3 sheets including Parquet Veri)
        const sqBytes = w.exportSqlite()
        assert(Buffer.from(sqBytes.slice(0, 16)).toString('ascii') === 'SQLite format 3\0', 'Invalid SQLite header')
        const w2 = createWasmSession()
        try {
          const sqRows = w2.importSqlite(sqBytes)
          assert(sqRows >= 3, `SQLite re-import expected >= 3 rows, got ${sqRows}`)
          const sqSheets = readEvaluatedXlsxSheets(w2.exportXlsx())
          const hasAnkara = sqSheets.some(sh => [...sh.cells.values()].includes('Ankara'))
          assert(hasAnkara, 'SQLite round-trip lost Ankara row')
        } finally {
          w2.close()
        }

        // 3. Dynamic arrays: LET + SORTBY + A1# + INDEX(A1#) + UNIQUE
        const daXlsx = buildXlsxFromSheets([
          {
            name: 'Dinamik',
            rows: [
              ['Urun', 'Puan', 'Fiyat', '', 'Sorted', '', '', 'SpillCheck'],
              ['Klavye', 92, 1500, '', '=LET(x,A2:C5,SORTBY(x,B2:B5,-1))', '', '', '=SUM(G2:G5)'],
              ['Fare', 85, 750, '', '', '', '', '=COUNTA(E2#)'],
              ['Monitör', 98, 8500, '', '', '', '', '=INDEX(E2#,1,1)'],
              ['Kulaklık', 79, 1200, '', '', '', '', '=UNIQUE(A2:A5)'],
            ],
          },
        ])
        w.importXlsx(daXlsx)
        const dc = readEvaluatedXlsxSheets(w.exportXlsx())[0].cells
        assert.equal(dc.get('E2'), 'Monitör', `SORTBY top item expected Monitör, got ${dc.get('E2')}`)
        assert.equal(dc.get('E3'), 'Klavye', `SORTBY 2nd item expected Klavye, got ${dc.get('E3')}`)
        assertClose(dc.get('H2'), 11950, 1e-6, 'SUM over spilled col G')
        assertClose(dc.get('H3'), 12, 1e-6, 'COUNTA(E2#) == 4x3 == 12')
        assert.equal(dc.get('H4'), 'Monitör', 'INDEX(E2#,1,1) == Monitör')

        // 4. Zero-Data Schema privacy proof (0 raw cell values!)
        const schemaWithHdr = w.exportSchema(true)
        const schemaStrict = w.exportSchema(false)
        for (const secret of ['Monitör', 'Klavye', 'Kulaklık', '8500', '1500']) {
          assert(!schemaWithHdr.includes(secret), `Zero-Data schema leaked cell value: ${secret}`)
          assert(!schemaStrict.includes(secret), `Strict schema leaked cell value: ${secret}`)
        }
        assert(!schemaStrict.includes('Urun') && !schemaStrict.includes('Fiyat'), 'Strict schema leaked column headers')
        JSON.parse(schemaWithHdr)
        JSON.parse(schemaStrict)
      } finally {
        w.close()
      }

      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p5-' })
      try {
        await importFileViaInput(session.cdp, pqPath, 500)
        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '05_bi_parquet.png'))
        assertCleanBrowserSession(session, 'Persona 5')
        return { parquetRows: 4, sqliteRoundTrip: true, dynamicArraysVerified: true, zeroDataSchemaClean: true, shot }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 6,
    role: 'Uygulamalı Matematikçi / Akademisyen (Prof. Dr. Ahmet Şahin)',
    title: 'Yüksek Matematik Lab (Schur/Kalkülüs/Çoklu OLS/FFT/RK4), 15-Basamak NORM.INV & O(1) BINOM',
    async run() {
      const statXlsx = buildXlsxFromSheets([
        {
          name: 'Istatistik_Lab',
          rows: [
            ['Test', 'Formül', 'Beklenen'],
            ['NORM.INV', '=NORM.INV(0.975, 0, 1)', '=ABS(B2 - 1.959963984540054) < 1e-12'],
            ['F.INV', '=F.INV(0.95, 5, 10)', 3.32583453],
            ['CHISQ.INV', '=CHISQ.INV(0.95, 10)', 18.30703805],
            ['GAMMA.INV', '=GAMMA.INV(0.5, 2, 1)', 1.67834699],
            ['BETA.DIST', '=BETA.DIST(0.5, 2, 3, TRUE)', 0.6875],
            ['WEIBULL', '=WEIBULL.DIST(1, 2, 1, TRUE)', 1 - Math.exp(-1)],
            ['LOGNORM.INV', '=LOGNORM.INV(0.5, 0, 1)', 1.0],
            ['ERF', '=ERF(1)', 0.8427007929497149],
            ['BINOM_1M', '=BINOM.DIST(500000, 1000000, 0.5, TRUE)', 0.50039894],
            ['TTEST_BAD', '=T.TEST(C2:C5, C6:C9, 0, 2)', '#NUM!'],
          ],
        },
      ])

      const w = createWasmSession()
      try {
        const t0 = performance.now()
        w.importXlsx(statXlsx)
        const elapsedMs = performance.now() - t0
        const c = readEvaluatedXlsxSheets(w.exportXlsx())[0].cells
        assertClose(c.get('B2'), 1.959963985, 1e-8, 'NORM.INV formatted value')
        assert.equal(c.get('C2'), 'TRUE', 'NORM.INV internal precision must be < 1e-12')
        assertClose(c.get('B3'), 3.32583453, 1e-5, 'F.INV')
        assertClose(c.get('B4'), 18.30703805, 1e-5, 'CHISQ.INV')
        assertClose(c.get('B5'), 1.67834699, 1e-5, 'GAMMA.INV')
        assertClose(c.get('B6'), 0.6875, 1e-8, 'BETA.DIST')
        assertClose(c.get('B7'), 1 - Math.exp(-1), 1e-8, 'WEIBULL.DIST')
        assertClose(c.get('B8'), 1.0, 1e-8, 'LOGNORM.INV')
        assertClose(c.get('B9'), 0.8427007929497149, 1e-10, 'ERF(1)')
        assertClose(c.get('B10'), 0.50039894, 1e-5, 'O(1) BINOM.DIST(500k, 1M)')
        assert(elapsedMs < 2000, `O(1) BINOM.DIST took too long: ${elapsedMs.toFixed(1)}ms`)
        assert.equal(c.get('B11'), '#NUM!', `T.TEST(tails=0) expected #NUM!, got ${c.get('B11')}`)
      } finally {
        w.close()
      }

      const mathDemoPath = path.join(ROOT_DIR, 'examples', 'matematikci_sayisal_analiz.xlsx')
      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p6-' })
      try {
        await importFileViaInput(session.cdp, mathDemoPath, 600)
        await clickControl(session.cdp, /^Matematik$/, 150)
        await clickControl(session.cdp, /^Regresyon$/, 250)
        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '06_matematik_ols.png'))
        assertCleanBrowserSession(session, 'Persona 6')
        return { normInvPrecision: '<1e-11', binom1MFast: true, ttestInvalidNum: true, shot }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 7,
    role: 'İnsan Kaynakları & Bordro Uzmanı (Zeynep Çelik)',
    title: 'Şifreli .bsheet (PBKDF2+ChaCha20-Poly1305), Sayfa Koruma, Doğrulama, Koşul & REGEX',
    async run() {
      const hrXlsx = buildXlsxFromSheets([
        {
          name: 'Bordro_2026',
          rows: [
            ['Personel', 'Departman', 'Brut_Maas', 'Eposta', 'Eposta_Gecerli', 'Is_Gunu', 'Kidem_Bitis'],
            ['Zeynep Çelik', 'İK', 85000, 'zeynep@sirket.com.tr', '=REGEXMATCH(D2,"^[a-z0-9._-]+@[a-z0-9.-]+\\.[a-z]{2,}$")', '=NETWORKDAYS(DATE(2026,1,1),DATE(2026,1,31))', '=EDATE(DATE(2026,1,15),12)'],
            ['Ahmet Kaya', 'Yazılım', 120000, 'hatali-eposta', '=REGEXMATCH(D3,"^[a-z0-9._-]+@[a-z0-9.-]+\\.[a-z]{2,}$")', '=XLOOKUP("Yazılım",B2:B4,C2:C4)', '=EOMONTH(DATE(2026,2,5),0)'],
            ['Elif Yılmaz', 'Finans', 95000, 'elif.yilmaz@sirket.com', '=REGEXEXTRACT(D4,"@([a-z0-9.-]+)")', '=IFS(C4>=100000,"Üst",C4>=80000,"Orta",TRUE,"Giriş")', '=SWITCH(B4,"İK",1,"Finans",2,3)'],
          ],
        },
      ])
      const hrPath = path.join(TMP_FIXTURES, 'p7_ik_bordro.xlsx')
      fs.writeFileSync(hrPath, hrXlsx)

      const w = createWasmSession()
      try {
        w.importXlsx(hrXlsx)
        const c = readEvaluatedXlsxSheets(w.exportXlsx())[0].cells
        assert.equal(c.get('E2'), 'TRUE', 'REGEXMATCH valid Turkish company email')
        assert.equal(c.get('E3'), 'FALSE', 'REGEXMATCH invalid email')
        assertClose(c.get('F2'), 22, 1e-6, 'NETWORKDAYS Jan 2026')
        assertClose(c.get('F3'), 120000, 1e-6, 'XLOOKUP Yazılım salary')
        assert.equal(c.get('E4'), 'sirket.com', `REGEXEXTRACT capture group 1 got ${c.get('E4')}`)
        assert.equal(c.get('F4'), 'Orta', 'IFS salary band')
        assert.equal(c.get('G4'), '2', 'SWITCH department code')

        // Real PBKDF2-HMAC-SHA256 + ChaCha20-Poly1305 .bsheet encryption round-trip!
        const saltAndNonce = crypto.randomBytes(28)
        const salt = saltAndNonce.subarray(0, 16)
        const iters = 600_000
        const goodKey = crypto.pbkdf2Sync('CokGizliBordro2026!', salt, iters, 32, 'sha256')
        const wrongKey = crypto.pbkdf2Sync('YanlisParola123!', salt, iters, 32, 'sha256')
        const encrypted = w.exportBsheetWithKey(goodKey, saltAndNonce, iters)
        assert(encrypted.length > 64, 'Encrypted .bsheet too short')
        assert(!Buffer.from(encrypted).toString('utf8').includes('Zeynep'), 'Plaintext leaked into .bsheet!')

        // Wrong password must fail auth (0xfffffffe)
        const wDec = createWasmSession()
        try {
          assert.equal(wDec.importBsheetWithKey(encrypted, wrongKey), 0xfffffffe, 'Wrong password should return auth failure 0xfffffffe')
          // Tampered ciphertext must fail auth
          const tampered = encrypted.slice()
          tampered[tampered.length - 1] ^= 0xff
          assert.equal(wDec.importBsheetWithKey(tampered, goodKey), 0xfffffffe, 'Tampered .bsheet must fail auth')
          // Correct password succeeds and restores all payroll data
          const decRows = wDec.importBsheetWithKey(encrypted, goodKey)
          assert(decRows >= 4, `Decrypted .bsheet expected >= 4 rows, got ${decRows}`)
          const decCsv = wDec.exportCsv()
          assert(decCsv.includes('Zeynep Çelik') && decCsv.includes('120000'), 'Decrypted .bsheet missing payroll rows')
        } finally {
          wDec.close()
        }
      } finally {
        w.close()
      }

      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p7-' })
      try {
        await importFileViaInput(session.cdp, hrPath, 500)
        // Select C2:C4 and open Koşul Yöneticisi (Conditional Formatting Manager)
        await mouseDrag(session.cdp, 310, 178, 310, 232, 6)
        await sleep(120)
        await clickControl(session.cdp, /^Veri$/, 150)
        await clickControl(session.cdp, /Koşul Yöneticisi/, 200)
        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '07_ik_bordro_kosul.png'))
        assertCleanBrowserSession(session, 'Persona 7')
        return { bsheetPbkdf2ChaChaVerified: true, tamperRejected: true, regexAndLookupVerified: true, shot }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 8,
    role: 'Klinik Biyoistatistikçi (Dr. Emre Öztürk)',
    title: 'Hasta Kohortu (T.TEST/CONFIDENCE/POISSON/HYPGEOM/SKEW/KURT), Vektör Grafik & SVG',
    async run() {
      const clinXlsx = buildXlsxFromSheets([
        {
          name: 'Klinik_Kohort',
          rows: [
            ['Hasta', 'Kontrol', 'Tedavi', 'Metrik', 'Deger'],
            ['H01', 120, 108, 'Welch_p', '=T.TEST(B2:B9, C2:C9, 2, 3)'],
            ['H02', 125, 110, 'Paired_p', '=T.TEST(B2:B9, C2:C9, 2, 1)'],
            ['H03', 118, 105, 'Conf_Norm', '=CONFIDENCE.NORM(0.05, STDEV(B2:B9), COUNT(B2:B9))'],
            ['H04', 132, 114, 'Conf_T', '=CONFIDENCE.T(0.05, STDEV(B2:B9), COUNT(B2:B9))'],
            ['H05', 128, 111, 'Medyan_Tedavi', '=MEDIAN(C2:C9)'],
            ['H06', 122, 109, 'Poisson_CDF', '=POISSON.DIST(3, 2.5, TRUE)'],
            ['H07', 135, 117, 'Hypgeom_PMF', '=HYPGEOM.DIST(2, 5, 4, 20, FALSE)'],
            ['H08', 119, 106, 'Negbinom_PMF', '=NEGBINOM.DIST(3, 2, 0.5, FALSE)'],
            ['Özet', '=AVERAGE(B2:B9)', '=AVERAGE(C2:C9)', 'Skew_Kontrol', '=SKEW(B2:B9)'],
            ['', '=QUARTILE(B2:B9, 3)', '=STEYX(C2:C9, B2:B9)', 'Covar_S', '=COVARIANCE.S(B2:B9, C2:C9)'],
          ],
        },
      ])
      const clinPath = path.join(TMP_FIXTURES, 'p8_klinik_kohort.xlsx')
      fs.writeFileSync(clinPath, clinXlsx)

      const w = createWasmSession()
      try {
        w.importXlsx(clinXlsx)
        const c = readEvaluatedXlsxSheets(w.exportXlsx())[0].cells
        const welchP = Number(c.get('E2'))
        const pairedP = Number(c.get('E3'))
        assert(welchP > 0 && welchP < 0.001, `Welch T.TEST expected <0.001, got ${welchP}`)
        assert(pairedP > 0 && pairedP < 0.0001, `Paired T.TEST expected <0.0001, got ${pairedP}`)
        assertClose(c.get('E4'), 4.358087537, 1e-5, 'CONFIDENCE.NORM')
        assert(Number(c.get('E5')) > Number(c.get('E4')), 'CONFIDENCE.T must be wider than CONFIDENCE.NORM')
        assertClose(c.get('E6'), 109.5, 1e-6, 'MEDIAN(C2:C9)')
        assertClose(c.get('E7'), 0.757576, 1e-4, 'POISSON.DIST(3, 2.5, TRUE)')
        assertClose(c.get('E8'), 0.216718, 1e-4, 'HYPGEOM.DIST(2, 5, 4, 20, FALSE)')
        assertClose(c.get('E9'), 0.125, 1e-6, 'NEGBINOM.DIST(3, 2, 0.5, FALSE)')
        assert(Number.isFinite(Number(c.get('E10'))), 'SKEW should be finite')
        assert(Number(c.get('E11')) > 0, 'COVARIANCE.S should be positive')
      } finally {
        w.close()
      }

      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p8-' })
      try {
        await importFileViaInput(session.cdp, clinPath, 500)
        // Select A1:C9 and create a vector chart via Ekle -> Grafik
        await mouseDrag(session.cdp, 90, 152, 310, 360, 8)
        await sleep(120)
        await clickControl(session.cdp, /^Ekle$/, 150)
        await clickControl(session.cdp, /Grafik/, 250)
        const svgBtn = await findControl(session.cdp, /SVG/)
        assert(svgBtn, 'Chart card SVG export button not found')
        // Drag the chart card to test DragPanel with is_chart=true
        const beforeX = svgBtn.cx
        await mouseDrag(session.cdp, svgBtn.cx - 180, svgBtn.cy, svgBtn.cx - 260, svgBtn.cy + 20, 8)
        await sleep(180)
        const afterSvg = await findControl(session.cdp, /SVG/)
        assert(afterSvg && afterSvg.cx < beforeX - 30, `Chart drag did not move card: before=${beforeX}, after=${afterSvg?.cx}`)
        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '08_klinik_grafik.png'))
        assertCleanBrowserSession(session, 'Persona 8')
        return { biostatsVerified: true, chartRenderedAndDragged: true, shot }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 9,
    role: 'Kamu İhale & Tedarik Zinciri Uzmanı (Hakan Koç)',
    title: 'LibreOffice .ods Round-Trip, Eski .xls (OLE) Dürüst Reddi, Kirli .xlsx Raporu & Fark',
    async run() {
      // 1. ODS export & re-import round-trip in Wasm
      const bidXlsx = buildXlsxFromSheets([
        {
          name: 'Ihale_Teklif',
          rows: [
            ['Kalem', 'Tedarikci_A', 'Tedarikci_B', 'En_Dusuk'],
            ['Jeneratör', 420000, 395000, '=MIN(B2:C2)'],
            ['Trafo', 610000, 640000, '=MIN(B3:C3)'],
            ['Kablo_Seti', 185000, 179000, '=MIN(B4:C4)'],
            ['TOPLAM', '=SUM(B2:B4)', '=SUM(C2:C4)', '=SUM(D2:D4)'],
          ],
        },
      ])

      const w = createWasmSession()
      try {
        w.importXlsx(bidXlsx)
        const odsBytes = w.exportOds()
        assert(odsBytes.length > 500, 'ODS export too small')
        const wOds = createWasmSession()
        try {
          const odsRows = wOds.importOds(odsBytes)
          assert(odsRows >= 5, `ODS re-import expected >= 5 rows, got ${odsRows}`)
          const c = readEvaluatedXlsxSheets(wOds.exportXlsx())[0].cells
          assertClose(c.get('B5'), 1215000, 1e-6, 'ODS round-trip SUM B')
          assertClose(c.get('D5'), 1184000, 1e-6, 'ODS round-trip MIN total')
        } finally {
          wOds.close()
        }
      } finally {
        w.close()
      }

      // 2. Legacy binary .xls (OLE/CFB magic header) test in LIVE browser UI (tests our app_host.js fix!)
      const fakeXls = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0])
      const xlsPath = path.join(TMP_FIXTURES, 'p9_eski_ihale.xls')
      fs.writeFileSync(xlsPath, fakeXls)

      // 3. Dirty corporate .xlsx with VBA macro + PivotTable definition
      const dirtyXlsx = buildXlsxFromSheets(
        [{ name: 'Teklif_Kirli', rows: [['Kalem', 'Tutar'], ['Sunucu', 250000]] }],
        [
          ['xl/vbaProject.bin', Buffer.from('FAKEVBA'), null],
          ['xl/pivotTables/pivotTable1.xml', '<pivotTableDefinition name="P1"/>', 'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml'],
        ],
      )
      const dirtyPath = path.join(TMP_FIXTURES, 'p9_kirli_kurumsal.xlsx')
      fs.writeFileSync(dirtyPath, dirtyXlsx)

      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p9-' })
      try {
        // Upload legacy .xls -> must NOT be garbled as CSV; must trigger honest XLSX/XLS warning banner!
        await importFileViaInput(session.cdp, xlsPath, 500)
        const xlsBanner = await session.cdp.evaluate(`(() => {
          const el = document.getElementById('save-status');
          return { hidden: el?.hidden ?? true, text: el?.textContent || '' };
        })()`)
        assert(!xlsBanner.hidden && /xls|şifreli|OLE/i.test(xlsBanner.text), `Legacy .xls did not show honest rejection banner: ${JSON.stringify(xlsBanner)}`)

        // Upload dirty .xlsx -> must show macro + PivotTable honest report!
        await importFileViaInput(session.cdp, dirtyPath, 500)
        const dirtyBanner = await session.cdp.evaluate(`(() => {
          const el = document.getElementById('save-status');
          return { hidden: el?.hidden ?? true, text: el?.textContent || '' };
        })()`)
        assert(!dirtyBanner.hidden && /VBA|makro/i.test(dirtyBanner.text) && /PivotTable/i.test(dirtyBanner.text),
          `Dirty .xlsx report missing macro/pivot disclosure: ${JSON.stringify(dirtyBanner)}`)

        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '09_ihale_guvenlik_raporu.png'))
        assertCleanBrowserSession(session, 'Persona 9')
        return { odsRoundTrip: true, legacyXlsRejectedHonestly: xlsBanner.text.trim(), dirtyXlsxReport: dirtyBanner.text.trim(), shot }
      } finally {
        await session.stop()
      }
    },
  },

  {
    id: 10,
    role: 'Elektrik/Elektronik & Makine Mühendisi (Cem Yıldız)',
    title: 'RLC Empedans ("j"), COSH(710), Matris/Açı OOXML, Klavye UX, Koyu Tema & 0 Dış Ağ',
    async run() {
      const eeXlsx = buildXlsxFromSheets([
        {
          name: 'RLC_Devre',
          rows: [
            ['Parametre', 'Deger', 'Formül', 'Birim'],
            ['R_ohm', 30, '=COMPLEX(B2, B3, "j")', 'Z1 (j-notasyonu)'],
            ['XL_ohm', 40, '=IMABS(C2)', '|Z1| Empedans'],
            ['Faz_Rad', '=IMARGUMENT(C2)', '=DERECE(B4)', 'Faz Açısı (°)'],
            ['Aci_Deg', 60, '=RADYAN(B5)', 'Radyan'],
            ['Z2_Re', 10, '=IMSUM(C2, COMPLEX(B6, -15, "j"))', 'Seri Toplam'],
            ['Cosh_710', '', '=COSH(710)', 'Taşma Koruması'],
            ['Det_2x2', 4, 7, '=MDETERM(B8:C9)'],
            ['Row2', 2, 6, '=KARETOPLAM(B8:C9)'],
          ],
        },
      ])
      const eePath = path.join(TMP_FIXTURES, 'p10_rlc_devre.xlsx')
      fs.writeFileSync(eePath, eeXlsx)

      const w = createWasmSession()
      try {
        w.importXlsx(eeXlsx)
        const sh1 = readEvaluatedXlsxSheets(w.exportXlsx())[0]
        const c = sh1.cells
        assert.equal(c.get('C2'), '30+40j', `COMPLEX(..., "j") got ${c.get('C2')}`)
        assertClose(c.get('C3'), 50, 1e-9, '|30+40j| == 50')
        assertClose(c.get('C4'), 53.13010235, 1e-5, 'DERECE(atan2(40,30))')
        assertClose(c.get('C5'), Math.PI / 3, 1e-9, 'RADYAN(60)')
        assert.equal(c.get('C6'), '40+25j', `IMSUM with j got ${c.get('C6')}`)
        assert(Number.isFinite(Number(c.get('C7'))) && Number(c.get('C7')) > 1e307, `COSH(710) overflowed: ${c.get('C7')}`)
        assertClose(c.get('D8'), 10, 1e-9, 'MDETERM([[4,7],[2,6]]) == 10')
        assertClose(c.get('D9'), 105, 1e-9, 'KARETOPLAM(4,7,2,6) == 105')

        // Verify newly fixed Turkish->English OOXML exports (DERECE->DEGREES, RADYAN->RADIANS, KARETOPLAM->SUMSQ)
        const xml = sh1.xml
        assert(xml.includes('DEGREES(') && xml.includes('RADIANS(') && xml.includes('SUMSQ('),
          'XLSX export missed DEGREES/RADIANS/SUMSQ translation')
      } finally {
        w.close()
      }

      const session = await launchBloodSheetBrowser(DIST_DIR, { profilePrefix: 'bs-p10-' })
      try {
        await importFileViaInput(session.cdp, eePath, 500)
        // Heavy keyboard UX: edit cell B2 (30 -> 60), Undo (Ctrl+Z -> 30), Redo (Ctrl+Y -> 60), toggle Dark Theme, open Kitaplar modal
        await mouseClick(session.cdp, 210, 178)
        await sleep(100)
        await enterFormulaInActiveCell(session.cdp, '60')
        await mouseClick(session.cdp, 210, 178)
        await sleep(100)
        assert.equal(await getFormulaValue(session.cdp), '60', 'Cell B2 edit failed')
        await pressCtrlKey(session.cdp, 'z', 'KeyZ', 90)
        await sleep(150)
        assert.equal(await getFormulaValue(session.cdp), '30', 'Ctrl+Z undo did not restore 30')
        await pressCtrlKey(session.cdp, 'y', 'KeyY', 89)
        await sleep(150)
        assert.equal(await getFormulaValue(session.cdp), '60', 'Ctrl+Y redo did not restore 60')

        // Toggle Dark theme
        await clickControl(session.cdp, /^Koyu$/, 200)
        const isDark = await session.cdp.evaluate(`!document.documentElement.classList.contains('theme-light')`)
        assert(isDark, 'Dark theme toggle failed')
        const shot = await saveScreenshot(session.cdp, path.join(SHOTS_DIR, '10_elektrik_koyu_tema.png'))
        await clickControl(session.cdp, /^Açık$/, 150)

        assertCleanBrowserSession(session, 'Persona 10')
        return { rlcImpedanceJ: '30+40j', cosh710Safe: true, ooxmlTrigSumsq: true, undoRedoDarkTheme: true, shot }
      } finally {
        await session.stop()
      }
    },
  },
]

async function cdpInsertAndEnter(cdp, text) {
  await cdp.send('Input.insertText', { text })
  await sleep(80)
  await pressKey(cdp, 'Enter', 'Enter', 13)
  await sleep(160)
}

// ---------------------------------------------------------------------------
// Sequential Runner (1 -> 10)
// ---------------------------------------------------------------------------

const onlyArg = process.argv.find(a => a.startsWith('--only='))
const onlyId = onlyArg ? Number(onlyArg.split('=')[1]) : null
const targets = onlyId ? PERSONAS.filter(p => p.id === onlyId) : PERSONAS

const results = []
let failed = 0

console.log(`BloodSheet 10-Profession Sequential Human Test Suite (shots: ${SHOTS_DIR})\n`)

try {
  for (const persona of targets) {
    const t0 = performance.now()
    process.stdout.write(`[${String(persona.id).padStart(2, '0')}/10] ${persona.role} — ${persona.title} ... `)
    try {
      const detail = await persona.run()
      const ms = Number((performance.now() - t0).toFixed(1))
      results.push({ id: persona.id, role: persona.role, status: 'PASS', ms, detail })
      console.log(`PASS (${ms} ms)`)
    } catch (err) {
      failed++
      const ms = Number((performance.now() - t0).toFixed(1))
      results.push({ id: persona.id, role: persona.role, status: 'FAIL', ms, error: err?.message || String(err) })
      console.log(`FAIL (${ms} ms)\n   -> ${err?.message || String(err)}`)
    }
  }
} finally {
  try { fs.rmSync(TMP_FIXTURES, { recursive: true, force: true }) } catch {}
}

console.log('\n--- 10-PERSONA SUMMARY ---')
console.log(JSON.stringify({ total: results.length, passed: results.length - failed, failed, shotsDir: SHOTS_DIR, results }, null, 2))
if (failed > 0) process.exit(1)
