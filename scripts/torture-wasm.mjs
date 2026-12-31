// Standalone Wasm ABI torture and fuzz harness for BloodSheet.
// Uses only Node built-ins. Run from the repository root:
//   node scripts/torture-wasm.mjs

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

const wasmPath = resolve('dist/surface.wasm')
const wasmBytes = readFileSync(wasmPath)

// ---------------------------------------------------------------------------
// Pure-Node ZIP writer/reader (store + DeflateRaw) for fixtures and audit
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  CRC_TABLE[n] = c >>> 0
}

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = (CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0
  }
  return (c ^ 0xffffffff) >>> 0
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data
  if (typeof data === 'string') return Buffer.from(data, 'utf8')
  return Buffer.from(data)
}

function buildZip(entries, opts = {}) {
  const localChunks = []
  const centralChunks = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const raw = toBuffer(entry.data)
    const store = entry.store === true || opts.store === true
    const method = store ? 0 : 8
    const comp = store ? raw : deflateRawSync(raw)
    const crc = crc32(raw)
    const claimedUncomp = entry.claimedUncomp ?? opts.claimedUncomp ?? raw.length
    const claimedComp = entry.claimedComp ?? comp.length
    const flags = 0x0800 // UTF-8 names
    const dosTime = 0
    const dosDate = 0x0021 // 1980-01-01

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(claimedComp, 18)
    local.writeUInt32LE(claimedUncomp, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)

    localChunks.push(local, name, comp)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(dosTime, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(claimedComp, 20)
    central.writeUInt32LE(claimedUncomp, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)

    centralChunks.push(central, name)
    offset += local.length + name.length + comp.length
  }

  const centralBuf = Buffer.concat(centralChunks)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localChunks, centralBuf, eocd])
}

function readZip(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  assert(eocd >= 0, 'ZIP audit: EOCD not found')
  const total = buf.readUInt16LE(eocd + 10)
  let pos = buf.readUInt32LE(eocd + 16)
  const files = new Map()
  for (let i = 0; i < total; i++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, 'ZIP audit: bad central header')
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOff = buf.readUInt32LE(pos + 42)
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen

    assert.equal(buf.readUInt32LE(localOff), 0x04034b50, `ZIP audit: bad local header for ${name}`)
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const comp = buf.subarray(dataStart, dataStart + compSize)
    let data
    if (method === 0) {
      data = Buffer.from(comp)
    } else if (method === 8) {
      data = inflateRawSync(comp)
    } else {
      throw new Error(`ZIP audit: unsupported method ${method} for ${name}`)
    }
    files.set(name, data)
  }
  return files
}

// ---------------------------------------------------------------------------
// Small CSV helpers
// ---------------------------------------------------------------------------

function csvImportField(value) {
  return '"' + String(value).replaceAll('"', '""') + '"'
}

function csvImportRow(values) {
  return values.map(csvImportField).join(',')
}

function parseCsv(text) {
  const rows = []
  let row = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"' && cur.length === 0) {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cur)
      cur = ''
    } else if (ch === '\n') {
      row.push(cur)
      rows.push(row)
      row = []
      cur = ''
    } else if (ch === '\r' && text[i + 1] === '\n') {
      // ignore CR of CRLF line ending
    } else {
      cur += ch
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur)
    rows.push(row)
  }
  return rows
}

// ---------------------------------------------------------------------------
// Dirty corporate .xlsx fixture
// ---------------------------------------------------------------------------

function buildDirtyCorporateXlsx() {
  const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

  const contentTypes = xmlHead +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
    '</Types>'

  const rootRels = xmlHead +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>'

  const workbook = xmlHead +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<workbookPr date1904="1"/>' +
    '<sheets>' +
    '<sheet name="Finans" sheetId="1" r:id="rId1"/>' +
    '<sheet name="GizliSayfa" sheetId="2" state="hidden" r:id="rId2"/>' +
    '</sheets>' +
    '</workbook>'

  const workbookRels = xmlHead +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
    '</Relationships>'

  const strings = ['Kalem', 'Pay', 'Sıralı', 'Tutar', 'Kontrol', 'SpilRef', 'EskiDizi', 'GizliMetin']
  const sharedStrings = xmlHead +
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + strings.length +
    '" uniqueCount="' + strings.length + '">' +
    strings.map((s) => '<si><t>' + s + '</t></si>').join('') +
    '</sst>'

  const styles = xmlHead +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
    '<font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF1F2937"/></font>' +
    '</fonts>' +
    '<fills count="3">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
    '</cellXfs>' +
    '<dxfs count="1"><dxf><font><color rgb="FF9C0006"/></font>' +
    '<fill><patternFill patternType="solid"><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf></dxfs>' +
    '</styleSheet>'

  const headerCells = strings.slice(0, 7)
    .map((_, i) => '<c r="' + 'ABCDEFG'[i] + '1" t="s" s="1"><v>' + i + '</v></c>')
    .join('')

  const sheet1 = xmlHead +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetData>' +
    '<row r="1">' + headerCells + '</row>' +
    '<row r="2">' +
    '<c r="A2"><v>30</v></c>' +
    '<c r="B2"><f t="shared" ref="B2:B4" si="0">A2*2</f><v>60</v></c>' +
    '<c r="C2" cm="1"><f t="array" ref="C2:C4">_xlfn.SORT(A2:A4)</f><v>10</v></c>' +
    '<c r="D2"><v>100</v></c>' +
    '<c r="E2"><f>1+1</f><v>999</v></c>' +
    '<c r="G2"><f t="array" ref="G2:G4">A2:A4*3</f><v>90</v></c>' +
    '</row>' +
    '<row r="3">' +
    '<c r="A3"><v>10</v></c>' +
    '<c r="B3"><f t="shared" si="0"/><v>20</v></c>' +
    '<c r="C3"><v>777</v></c>' +
    '<c r="D3"><v>50</v></c>' +
    '<c r="E3"><f>SUM(D:D)</f><v>175</v></c>' +
    '</row>' +
    '<row r="4">' +
    '<c r="A4"><v>20</v></c>' +
    '<c r="B4"><f t="shared" si="0"/><v>40</v></c>' +
    '<c r="C4"><v>888</v></c>' +
    '<c r="D4"><v>25</v></c>' +
    '<c r="E4"><f>SUM(2:2)</f><v>292</v></c>' +
    '</row>' +
    '<row r="5">' +
    '<c r="B5"><f t="shared" si="99"/><v>123</v></c>' +
    '<c r="F5"><f>C2#</f><v>10</v></c>' +
    '</row>' +
    '</sheetData>' +
    '<conditionalFormatting sqref="E2:E4">' +
    '<cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1"><formula>1</formula></cfRule>' +
    '</conditionalFormatting>' +
    '</worksheet>'

  const sheet2 = xmlHead +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetData><row r="1"><c r="A1" t="s"><v>7</v></c></row></sheetData>' +
    '</worksheet>'

  const chart1 = '<chart xmlns="http://schemas.openxmlformats.org/drawingml/2006/chart"><title>Eski Grafik</title></chart>'
  const pivot1 = '<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="PivotTable1"/>'
  const vba = Buffer.from('fake-vba-macro-project- bytes', 'utf8')
  const external1 = xmlHead +
    '<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<externalBook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/>' +
    '</externalLink>'
  const image1 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ])

  return buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/sharedStrings.xml', data: sharedStrings },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1 },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2 },
    { name: 'xl/charts/chart1.xml', data: chart1, store: true },
    { name: 'xl/pivotTables/pivotTable1.xml', data: pivot1 },
    { name: 'xl/vbaProject.bin', data: vba, store: true },
    { name: 'xl/externalLinks/externalLink1.xml', data: external1 },
    { name: 'xl/media/image1.png', data: image1, store: true },
  ])
}

const richXlsx = buildDirtyCorporateXlsx()

// ---------------------------------------------------------------------------
// Wasm ABI loading
// ---------------------------------------------------------------------------

const wasmModule = new WebAssembly.Module(wasmBytes)
assert.equal(WebAssembly.Module.imports(wasmModule).length, 0, 'Wasm module must have zero imports')
const instance = new WebAssembly.Instance(wasmModule, {})
const e = instance.exports

if (typeof e.__wasm_call_ctors === 'function') {
  e.__wasm_call_ctors()
}

const HEADER_WORDS = 32
const HEADER_BYTES = HEADER_WORDS * 4
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

const XLSX_FLAG_HAS_LOSS = 1
const XLSX_FLAG_VBA = 2
const XLSX_FLAG_DATE1904 = 4
const XLSX_FLAG_EXTERNAL = 8
const XLSX_FLAG_MISMATCH = 16
const XLSX_FLAG_ENCRYPTED_OR_XLS = 32
const IMPORT_FAILED = 0xffffffff

function alloc(n) {
  const ptr = e.blood_alloc(Math.max(1, n), 16) >>> 0
  assert(ptr > 0, `blood_alloc(${n}) failed`)
  return ptr
}

function withBytes(data, fn) {
  const raw = typeof data === 'string' ? encoder.encode(data) : data
  const size = Math.max(1, raw.length)
  const ptr = alloc(size)
  try {
    if (raw.length > 0) {
      new Uint8Array(e.memory.buffer, ptr, raw.length).set(raw)
    }
    return fn(ptr, raw.length)
  } finally {
    e.blood_free(ptr, size)
  }
}

function copyOutText(lenFn, copyFn, handle) {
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

function importXlsx(handle, data) {
  return withBytes(data, (ptr, len) => e.sheet_import_xlsx(handle, ptr, len) >>> 0)
}

function importCsv(handle, text) {
  return withBytes(text, (ptr, len) => e.sheet_import_csv(handle, ptr, len) >>> 0)
}

function importJson(handle, text) {
  return withBytes(text, (ptr, len) => e.sheet_import_json(handle, ptr, len) >>> 0)
}

function readImportReport(handle) {
  return copyOutText(e.sheet_import_report_len, e.sheet_import_report_copy, handle)
}

function readRawCsv(handle) {
  return copyOutText(e.sheet_export_csv_len, e.sheet_export_csv_copy, handle)
}

function readSafeCsv(handle) {
  return copyOutText(e.sheet_export_csv_safe_len, e.sheet_export_csv_copy, handle)
}

function readJson(handle) {
  return copyOutText(e.sheet_export_json_len, e.sheet_export_json_copy, handle)
}

function readSchema(handle, strict = false) {
  const lenFn = strict ? e.sheet_export_schema_strict_len : e.sheet_export_schema_len
  return copyOutText(lenFn, e.sheet_export_schema_copy, handle)
}

function readXlsx(handle) {
  return copyOutBytes(e.sheet_export_xlsx_len, e.sheet_export_xlsx_copy, handle)
}

function withSurface(fn) {
  const handle = e.open_surface(1280, 800, 1)
  assert(handle !== 0n, 'open_surface failed')
  const hdrPtr = alloc(HEADER_BYTES)
  let ts = 1_000_000n
  const s = {
    handle,
    step(label = 'liveness') {
      ts += 1_000_000n
      const ok = e.step_surface(handle, ts, 0, 0, 0, 0, hdrPtr, HEADER_WORDS) >>> 0
      assert(ok > 0, `${label}: step_surface returned 0`)
      return ok
    },
  }
  try {
    return fn(s)
  } finally {
    e.blood_free(hdrPtr, HEADER_BYTES)
    e.close_surface(handle)
  }
}

function loadRich(s) {
  const res = importXlsx(s.handle, richXlsx)
  assert.notEqual(res, IMPORT_FAILED, `rich xlsx import failed: ${readImportReport(s.handle)}`)
  assert(res > 0, `rich xlsx import expected rows > 0, got ${res}`)
  return res
}

function assertSurfaceUsable(s, label) {
  s.step(label)
  const rows = importCsv(s.handle, 'CANLI,42\n')
  assert.equal(rows, 1, `${label}: CSV import after torture failed`)
  const safe = readSafeCsv(s.handle)
  assert(safe.includes('CANLI') && safe.includes('42'), `${label}: safe CSV export after torture is broken: ${JSON.stringify(safe)}`)
}

// ---------------------------------------------------------------------------
// Test runner
// ---------------------------------------------------------------------------

const results = []

function test(name, fn) {
  const start = performance.now()
  try {
    const detail = fn()
    const ms = performance.now() - start
    results.push({ name, ok: true, ms, detail })
    console.log(`PASS  ${name} (${ms.toFixed(1)} ms)${detail ? ' - ' + detail : ''}`)
  } catch (err) {
    const ms = performance.now() - start
    results.push({ name, ok: false, ms, error: err })
    console.log(`FAIL  ${name} (${ms.toFixed(1)} ms)`)
    const msg = err && err.stack ? String(err.stack).split('\n').slice(0, 3).join('\n      ') : String(err)
    console.log('      ' + msg)
  }
}

// 1. Import-free Wasm module
console.log('')
console.log('BloodSheet Wasm Torture Suite')
console.log(`Wasm: ${wasmPath} (${wasmBytes.length} bytes)`)
console.log('')

test('wasm module has 0 imports', () => {
  assert.equal(WebAssembly.Module.imports(wasmModule).length, 0)
  return `imports=${WebAssembly.Module.imports(wasmModule).length}`
})

// 2. Default theme
test('default theme is light', () => {
  return withSurface((s) => {
    const dark = e.sheet_is_dark_theme(s.handle) >>> 0
    assert.equal(dark, 0, `expected sheet_is_dark_theme(h) === 0, got ${dark}`)
    s.step('light theme')
    return 'sheet_is_dark_theme=0'
  })
})

// 3. Rich dirty corporate XLSX import
test('dirty corporate xlsx import: flags, Turkish report, recalculation', () => {
  return withSurface((s) => {
    const rows = loadRich(s)
    assert.equal(rows, 5, `expected 5 XML rows in rich sheet, got ${rows}`)

    const flags = e.sheet_import_report_flags(s.handle) >>> 0
    for (const [bit, label] of [
      [XLSX_FLAG_HAS_LOSS, 'HAS_LOSS'],
      [XLSX_FLAG_VBA, 'VBA'],
      [XLSX_FLAG_DATE1904, 'DATE1904'],
      [XLSX_FLAG_EXTERNAL, 'EXTERNAL'],
      [XLSX_FLAG_MISMATCH, 'MISMATCH'],
    ]) {
      assert.notEqual(flags & bit, 0, `expected flag ${label} (${bit}) in flags=${flags}`)
    }
    assert.equal(flags & XLSX_FLAG_ENCRYPTED_OR_XLS, 0, `unexpected ENCRYPTED flag in ${flags}`)

    const report = readImportReport(s.handle)
    const reportLower = report.toLocaleLowerCase('tr-TR')
    for (const needle of ['pivot', 'grafik', 'vba', 'fark', '1904', 'gizli sayfa']) {
      assert(reportLower.includes(needle), `Turkish report missing "${needle}": ${report}`)
    }

    const rawCsv = readRawCsv(s.handle)
    const rawRows = parseCsv(rawCsv)
    // Formula preservation and shared formula expansion
    assert.equal(rawRows[1][1], '=A2*2', `shared master raw mismatch: ${rawRows[1][1]}`)
    assert.equal(rawRows[2][1], '=A3*2', `shared child 1 raw mismatch: ${rawRows[2][1]}`)
    assert.equal(rawRows[3][1], '=A4*2', `shared child 2 raw mismatch: ${rawRows[3][1]}`)
    assert.equal(rawRows[1][4], '=1+1', `mismatch cell raw mismatch: ${rawRows[1][4]}`)
    assert.equal(rawRows[2][4], '=SUM(D:D)', `SUM(D:D) raw mismatch: ${rawRows[2][4]}`)
    assert.equal(rawRows[3][4], '=SUM(2:2)', `SUM(2:2) raw mismatch: ${rawRows[3][4]}`)
    assert.equal(rawRows[4][5], '=C2#', `spill ref raw mismatch: ${rawRows[4][5]}`)

    const safeRows = parseCsv(readSafeCsv(s.handle))
    assert.deepEqual(safeRows[0].slice(0, 7), ['Kalem', 'Pay', 'Sıralı', 'Tutar', 'Kontrol', 'SpilRef', 'EskiDizi'])
    // Intentional mismatch: cached 999 must be recalculated to 2
    assert.equal(safeRows[1][4], '2', `1+1 should recalc to 2, got ${safeRows[1][4]}`)
    // Shared formula children recalculated from master pattern
    assert.equal(safeRows[1][1], '60')
    assert.equal(safeRows[2][1], '20')
    assert.equal(safeRows[3][1], '40')
    // Dynamic array SORT spill replaces static cached spill children 777 / 888
    assert.equal(safeRows[1][2], '10')
    assert.equal(safeRows[2][2], '20')
    assert.equal(safeRows[3][2], '30')
    // Legacy CSE array frozen to cached scalar 90
    assert.equal(safeRows[1][6], '90')
    // Orphan shared child frozen to cached 123
    assert.equal(safeRows[4][1], '123')
    // Exact SUM(D:D) and SUM(2:2)
    assert.equal(safeRows[2][3], '50')
    assert.equal(safeRows[3][3], '25')
    assert.equal(safeRows[2][4], '175', `SUM(D:D) expected 175, got ${safeRows[2][4]}`)
    assert.equal(safeRows[3][4], '292', `SUM(2:2) expected 292, got ${safeRows[3][4]}`)
    // Spill reference C2# spills F5:F7 = 10,20,30
    assert.equal(safeRows[4][5], '10', `F5 spill ref expected 10, got ${safeRows[4][5]}`)
    assert.equal(safeRows[5][5], '20', `F6 spill ref expected 20, got ${safeRows[5][5]}`)
    assert.equal(safeRows[6][5], '30', `F7 spill ref expected 30, got ${safeRows[6][5]}`)

    return `flags=0x${flags.toString(16)} rows=${rows} reportLines=${report.split('\n').length}`
  })
})

// 4. OLE/CFB magic
test('adversarial OLE/CFB magic rejected with ENCRYPTED_OR_XLS flag', () => {
  return withSurface((s) => {
    const ole = new Uint8Array(520)
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0)
    const res = importXlsx(s.handle, ole)
    assert.equal(res, IMPORT_FAILED, `OLE/CFB import should fail, got 0x${res.toString(16)}`)
    const flags = e.sheet_import_report_flags(s.handle) >>> 0
    assert.notEqual(flags & XLSX_FLAG_ENCRYPTED_OR_XLS, 0, `expected ENCRYPTED_OR_XLS flag, got 0x${flags.toString(16)}`)
    const report = readImportReport(s.handle)
    assert(report.includes('OLE/CFB') || report.includes('Şifreli'), `unexpected OLE report: ${report}`)
    s.step('after OLE')
    return `res=0x${res.toString(16)} flags=0x${flags.toString(16)}`
  })
})

// 5. Corrupt inputs
test('adversarial corrupt inputs never trap; surface remains usable', () => {
  return withSurface((s) => {
    const random = new Uint8Array(257)
    for (let i = 0; i < random.length; i++) {
      random[i] = (i * 37 + 11) & 0xff
    }
    // Ensure random garbage does not accidentally look like PK or OLE magic
    random[0] = 0x13

    const truncatedZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00])

    // A structurally valid ZIP whose central/local headers claim a ~2 GB uncompressed entry.
    const zipBomb = buildZip([
      {
        name: 'xl/worksheets/sheet1.xml',
        data: '<worksheet/>',
        store: true,
        claimedUncomp: 0x7ffffff0,
      },
    ], { store: true })

    // Valid ZIP container with truncated/malformed XML parts.
    const malformedXmlZip = buildZip([
      { name: '[Content_Types].xml', data: '<Types><Default' },
      { name: '_rels/.rels', data: '<Relationships><Relationship' },
      { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="Bad" sheetId="1" r:id="rId1">' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"' },
      { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row r="1"><c r="A1"><v>42' },
    ])

    const cases = [
      ['random garbage', random],
      ['truncated zip header', truncatedZip],
      ['zip bomb header', zipBomb],
      ['malformed xml inside valid zip', malformedXmlZip],
      ['0-byte buffer', new Uint8Array(0)],
    ]
    const observed = []
    for (const [label, bytes] of cases) {
      let res
      try {
        res = importXlsx(s.handle, bytes)
      } catch (err) {
        throw new Error(`${label} trapped: ${err && err.message ? err.message : err}`)
      }
      assert.equal(typeof res, 'number', `${label}: import result is not a number`)
      res = res >>> 0
      if (label === 'random garbage' || label === 'truncated zip header' || label === '0-byte buffer') {
        assert.equal(res, IMPORT_FAILED, `${label} should return 0xffffffff, got 0x${res.toString(16)}`)
      }
      observed.push(`${label}=0x${res.toString(16)}`)
      s.step(`after ${label}`)
    }

    assertSurfaceUsable(s, 'after corrupt inputs')
    // Verify the session still accepts another valid rich workbook after all mutations.
    const richRows = loadRich(s)
    assert.equal(richRows, 5)
    return observed.join('; ')
  })
})

// 6. Deep nested formula
test('adversarial 64-level nested formula does not trap', () => {
  return withSurface((s) => {
    const formula = '=' + '('.repeat(64) + '1' + ')'.repeat(64)
    const rows = importCsv(s.handle, csvImportRow([formula]) + '\n')
    assert.equal(rows, 1, `nested formula import expected 1 row, got ${rows}`)
    s.step('after nested formula')
    const raw = parseCsv(readRawCsv(s.handle))
    assert.equal(raw[0][0], formula, 'raw nested formula was not preserved')
    const safe = parseCsv(readSafeCsv(s.handle))
    const value = safe[0][0]
    assert(value === '1' || value.startsWith('#'), `unexpected nested formula result: ${JSON.stringify(value)}`)
    assertSurfaceUsable(s, 'after nested formula export')
    return `value=${value}`
  })
})

// 7. Mutual cycle
test('adversarial mutual cycle A1=B1, B1=C1, C1=A1 yields #CYCLE!', () => {
  return withSurface((s) => {
    const rows = importCsv(s.handle, csvImportRow(['=B1', '=C1', '=A1']) + '\n')
    assert.equal(rows, 1)
    s.step('after cycle')
    const safe = parseCsv(readSafeCsv(s.handle))
    assert.deepEqual(safe[0].slice(0, 3), ['#CYCLE!', '#CYCLE!', '#CYCLE!'], `expected #CYCLE! cells, got ${JSON.stringify(safe[0])}`)
    assertSurfaceUsable(s, 'after cycle export')
    return 'A1=B1=C1=#CYCLE!'
  })
})

// 8. Huge sparse full-column operations
test('adversarial full-column SUM/COUNTBLANK/MATCH exact results without trap', () => {
  return withSurface((s) => {
    const lines = []
    lines.push(csvImportRow([
      10,
      '=SUM(A:A)',
      '=COUNTBLANK(A:A)',
      '=MATCH("HEDEF",A:A,0)',
    ]))
    for (let r = 2; r <= 99; r++) {
      lines.push(',,,')
    }
    lines.push('HEDEF,,,')
    const csv = lines.join('\n') + '\n'
    const rows = importCsv(s.handle, csv)
    assert.equal(rows, 100, `sparse CSV expected 100 rows, got ${rows}`)
    s.step('after sparse formulas')
    const safe = parseCsv(readSafeCsv(s.handle))
    assert.equal(safe[0][0], '10', `A1 expected 10, got ${safe[0][0]}`)
    assert.equal(safe[0][1], '10', `SUM(A:A) expected 10, got ${safe[0][1]}`)
    assert.equal(safe[0][2], '1048574', `COUNTBLANK(A:A) expected 1048574, got ${safe[0][2]}`)
    assert.equal(safe[0][3], '100', `MATCH("HEDEF",A:A,0) expected 100, got ${safe[0][3]}`)
    assertSurfaceUsable(s, 'after sparse formulas export')
    return `SUM=${safe[0][1]} COUNTBLANK=${safe[0][2]} MATCH=${safe[0][3]}`
  })
})

// 9. OWASP CSV injection: raw preservation + whitespace-prefixed formula neutralization
test('OWASP raw CSV preserves inputs and neutralizes whitespace-prefixed formulas', () => {
  return withSurface((s) => {
    const inputs = [
      "=cmd|' /C calc'!A0",
      '+1+1',
      '-1+1',
      '@SUM(1,1)',
      '\t=1+1',
      '\r=1+1',
      '＝1+1',
      '   =1+1',
      '-42.5',
      '+1e5',
      'a;b',
      "'already",
    ]
    const expectedRaw = [
      "=cmd|' /C calc'!A0",
      '+1+1',
      '-1+1',
      '@SUM(1,1)',
      "'\t=1+1",
      "'\r=1+1",
      '＝1+1',
      "'   =1+1",
      '-42.5',
      '+1e5',
      'a;b',
      "'already",
    ]
    const csv = csvImportRow(inputs) + '\n'
    const rows = importCsv(s.handle, csv)
    assert.equal(rows, 1, `OWASP CSV import expected 1 row, got ${rows}`)
    s.step('after OWASP CSV import')
    const rawText = readRawCsv(s.handle)
    const parsed = parseCsv(rawText)
    assert.deepEqual(parsed[0], expectedRaw, `raw CSV mismatch: ${JSON.stringify(parsed[0])}`)
    return `rawCells=${parsed[0].length}`
  })
})

// 10. OWASP CSV injection: safe export guards literal cells
test('OWASP safe CSV guards dangerous cells, preserves numbers, quotes semicolons', () => {
  return withSurface((s) => {
    const dangerousDisplay = [
      "=cmd|' /C calc'!A0",
      '+1+1',
      '-1+1',
      '@SUM(1,1)',
      '\t=1+1',
      '\r=1+1',
      '＝1+1',
      '   =1+1',
    ]
    // Prefix apostrophe so CSV import stores these as literal text values,
    // not as evaluated formulas, to exercise the export-side guard.
    const importValues = [
      ...dangerousDisplay.map((v) => "'" + v),
      '-42.5',
      "'+1e5",
      'a;b',
      "'already",
    ]
    const csv = csvImportRow(importValues) + '\n'
    const rows = importCsv(s.handle, csv)
    assert.equal(rows, 1, `safe CSV fixture import expected 1 row, got ${rows}`)
    s.step('after safe CSV fixture import')

    const safeText = readSafeCsv(s.handle)
    const parsed = parseCsv(safeText)
    const expected = [
      ...dangerousDisplay.map((v) => "'" + v),
      '-42.5',
      '+1e5',
      'a;b',
      'already',
    ]
    assert.deepEqual(parsed[0], expected, `safe CSV output mismatch:\n  got:      ${JSON.stringify(parsed[0])}\n  expected: ${JSON.stringify(expected)}`)
    // Negative and scientific numeric-looking cells must stay unguarded.
    assert.equal(parsed[0][8], '-42.5')
    assert.equal(parsed[0][9], '+1e5')
    assert(!safeText.includes("'-42.5"), 'numeric -42.5 must not be guarded')
    assert(!safeText.includes("'+1e5"), 'numeric +1e5 must not be guarded')
    // Semicolon cell must be force-quoted by the safe writer.
    assert(safeText.includes('"a;b"'), `semicolon cell should be quoted in safe CSV: ${safeText}`)
    // Original apostrophe cell must not get double guarded.
    assert(!safeText.includes("''already"), `already-guarded cell must not be double guarded: ${safeText}`)
    return `guarded=${dangerousDisplay.length} quotedSemicolon=true`
  })
})

// 11. JSON date1904 and zero-data schema privacy
test('JSON date1904 envelope and zero-data schema privacy', () => {
  return withSurface((s) => {
    loadRich(s)
    const sentinel1 = 'GIZLI_TC_12345678901'
    const sentinel2 = 'MAAS_987654_TL'
    const sensitiveCsv =
      'Ad,Tutar\n' +
      sentinel1 + ',' + sentinel2 + '\n' +
      'Ahmet,12345\n'
    const rows = importCsv(s.handle, sensitiveCsv)
    assert.equal(rows, 3, `sensitive CSV import expected 3 rows, got ${rows}`)
    s.step('after sensitive import')

    const jsonText = readJson(s.handle)
    const jsonObj = JSON.parse(jsonText)
    assert(!Array.isArray(jsonObj), `date1904 JSON should be an envelope object, got array: ${jsonText.slice(0, 120)}`)
    assert.equal(jsonObj.date1904, true, `JSON date1904 expected true, got ${jsonObj.date1904}`)
    assert(Array.isArray(jsonObj.sheets), 'JSON envelope missing sheets array')
    assert(jsonText.includes(sentinel1) && jsonText.includes(sentinel2), 'JSON data export should contain cell values')

    const schemaText = readSchema(s.handle, false)
    const schemaObj = JSON.parse(schemaText)
    assert.equal(schemaObj.zeroData, true, 'header schema missing zeroData: true')
    assert(!schemaText.includes(sentinel1), `header schema leaked sentinel1: ${schemaText}`)
    assert(!schemaText.includes(sentinel2), `header schema leaked sentinel2: ${schemaText}`)
    assert(schemaText.includes('"header":"Ad"') && schemaText.includes('"header":"Tutar"'), 'header schema should include row-0 headers')

    const strictText = readSchema(s.handle, true)
    const strictObj = JSON.parse(strictText)
    assert.equal(strictObj.zeroData, true, 'strict schema missing zeroData: true')
    assert(!strictText.includes(sentinel1), `strict schema leaked sentinel1: ${strictText}`)
    assert(!strictText.includes(sentinel2), `strict schema leaked sentinel2: ${strictText}`)
    assert(!strictText.includes('"header":"Ad"'), `strict schema should omit row-0 headers: ${strictText}`)

    return `date1904=${jsonObj.date1904} headerSchema=${schemaText.length}B strictSchema=${strictText.length}B`
  })
})

// 12. XLSX export audit and roundtrip
test('XLSX export audit (calcPr/fullCalcOnLoad/dxfs) and roundtrip zero mismatch', () => {
  return withSurface((s) => {
    loadRich(s)
    const xlsx = readXlsx(s.handle)
    assert(xlsx.length > 400, `exported xlsx too small: ${xlsx.length}`)
    assert(xlsx[0] === 0x50 && xlsx[1] === 0x4b && xlsx[2] === 0x03 && xlsx[3] === 0x04, 'exported xlsx missing PK\\x03\\x04 magic')
    const buf = Buffer.from(xlsx)
    const files = readZip(buf)
    assert(files.has('xl/workbook.xml'), 'exported xlsx missing xl/workbook.xml')
    assert(files.has('xl/styles.xml'), 'exported xlsx missing xl/styles.xml')
    assert(files.has('xl/worksheets/sheet1.xml'), 'exported xlsx missing xl/worksheets/sheet1.xml')

    const workbookXml = files.get('xl/workbook.xml').toString('utf8')
    const stylesXml = files.get('xl/styles.xml').toString('utf8')
    assert(workbookXml.includes('<calcPr'), `workbook.xml missing <calcPr: ${workbookXml.slice(0, 300)}`)
    assert(workbookXml.includes('fullCalcOnLoad="1"'), `workbook.xml missing fullCalcOnLoad="1": ${workbookXml}`)
    assert(stylesXml.includes('<dxfs'), `styles.xml missing <dxfs: ${stylesXml.slice(0, 400)}`)
    assert(stylesXml.includes('FFFFC7CE') && stylesXml.includes('FF9C0006'), `styles.xml missing dxf colors: ${stylesXml}`)

    const reimportRows = importXlsx(s.handle, xlsx)
    assert.notEqual(reimportRows, IMPORT_FAILED, `re-import of exported xlsx failed: ${readImportReport(s.handle)}`)
    const flags = e.sheet_import_report_flags(s.handle) >>> 0
    assert.equal(flags & XLSX_FLAG_MISMATCH, 0, `re-import produced MISMATCH flag (flags=0x${flags.toString(16)}): ${readImportReport(s.handle)}`)
    return `xlsx=${xlsx.length}B reimportRows=${reimportRows} flags=0x${flags.toString(16)}`
  })
})

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

const passed = results.filter((r) => r.ok).length
const failed = results.filter((r) => !r.ok)
console.log('')
console.log(`Summary: ${passed}/${results.length} passed, ${failed.length} failed`)
if (failed.length > 0) {
  console.log('Failed cases:')
  for (const r of failed) {
    console.log(`  - ${r.name}: ${r.error && r.error.message ? r.error.message : String(r.error)}`)
  }
}
process.exitCode = failed.length > 0 ? 1 : 0
