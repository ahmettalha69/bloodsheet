// Pure-Node Turkish Industrial Engineering (SPC / LP / Pareto) .xlsx generator
// and BloodSheet Wasm verification script.
// Uses only Node built-ins: node:fs, node:path, node:zlib, node:assert/strict.
// Run from repository root:
//   node scripts/gen-ie-demo.mjs

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import assert from 'node:assert/strict'

const outXlsxPath = resolve('examples/endustri_muhendisi_uretim_hatti.xlsx')
const wasmPath = resolve('dist/surface.wasm')

// ---------------------------------------------------------------------------
// 1. Pure-Node ZIP builder & reader (Store + DeflateRaw, CRC-32)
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

function buildZip(entries) {
  const localChunks = []
  const centralChunks = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const comp = entry.store ? raw : deflateRawSync(raw)
    const method = entry.store ? 0 : 8
    const crc = crc32(raw)
    const flags = 0x0800
    const dosTime = 0
    const dosDate = 0x0021

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(comp.length, 18)
    local.writeUInt32LE(raw.length, 22)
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
    central.writeUInt32LE(comp.length, 20)
    central.writeUInt32LE(raw.length, 24)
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
  assert(eocd >= 0, 'ZIP EOCD signature not found')
  const total = buf.readUInt16LE(eocd + 10)
  let pos = buf.readUInt32LE(eocd + 16)
  const files = new Map()
  for (let i = 0; i < total; i++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, 'Bad ZIP central directory header')
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOff = buf.readUInt32LE(pos + 42)
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen

    assert.equal(buf.readUInt32LE(localOff), 0x04034b50, `Bad local header for ${name}`)
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const comp = buf.subarray(dataStart, dataStart + compSize)
    const data = method === 0 ? Buffer.from(comp) : inflateRawSync(comp)
    files.set(name, data)
  }
  return files
}

// ---------------------------------------------------------------------------
// 2. OOXML Builder Helpers
// ---------------------------------------------------------------------------

function escXml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function colLetters(col0) {
  let n = col0 + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function a1(row1, col0) {
  return `${colLetters(col0)}${row1}`
}

function formatNum(v) {
  if (Object.is(v, -0) || Math.abs(v) === 0) return '0'
  return Number(v)
    .toPrecision(15)
    .replace(/\.?0+$/, '')
    .replace(/(\.\d*?)0+(e[+-]?\d+)$/i, '$1$2')
    .replace(/\.(e[+-]?\d+)$/i, '$1')
}

class SharedStrings {
  constructor() {
    this.items = []
    this.map = new Map()
  }

  intern(text) {
    const key = String(text)
    if (this.map.has(key)) return this.map.get(key)
    const idx = this.items.length
    this.items.push(key)
    this.map.set(key, idx)
    return idx
  }

  toXml() {
    const n = this.items.length
    const body = this.items
      .map((s) => `<si><t xml:space="preserve">${escXml(s)}</t></si>`)
      .join('')
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${n}" uniqueCount="${n}">` +
      body +
      '</sst>'
    )
  }
}

class SheetBuilder {
  constructor(name, tabColorRgb, sst) {
    this.name = name
    this.tabColorRgb = tabColorRgb
    this.sst = sst
    this.rows = new Map()
    this.cols = []
    this.freezeRows = 1
    this.condFormats = []
  }

  setColWidth(col1, width) {
    this.cols.push({ min: col1, max: col1, width })
  }

  ensureRow(row1) {
    if (!this.rows.has(row1)) this.rows.set(row1, new Map())
    return this.rows.get(row1)
  }

  setText(row1, col0, text, styleId = 0) {
    const si = this.sst.intern(text)
    const sAttr = styleId > 0 ? ` s="${styleId}"` : ''
    this.ensureRow(row1).set(col0, `<c r="${a1(row1, col0)}"${sAttr} t="s"><v>${si}</v></c>`)
  }

  setNumber(row1, col0, num, styleId = 0) {
    const sAttr = styleId > 0 ? ` s="${styleId}"` : ''
    this.ensureRow(row1).set(col0, `<c r="${a1(row1, col0)}"${sAttr}><v>${formatNum(num)}</v></c>`)
  }

  setFormula(row1, col0, ooxmlFormula, cachedVal, styleId = 0, opts = {}) {
    const sAttr = styleId > 0 ? ` s="${styleId}"` : ''
    const cmAttr = opts.arrayRef ? ' cm="1"' : ''
    const fAttr = opts.arrayRef ? ` t="array" ref="${opts.arrayRef}"` : ''
    let tAttr = ''
    let vTag = ''
    if (cachedVal !== undefined && cachedVal !== null) {
      if (typeof cachedVal === 'string') {
        tAttr = ' t="str"'
        vTag = `<v>${escXml(cachedVal)}</v>`
      } else if (typeof cachedVal === 'boolean') {
        tAttr = ' t="b"'
        vTag = `<v>${cachedVal ? 1 : 0}</v>`
      } else {
        vTag = `<v>${formatNum(cachedVal)}</v>`
      }
    }
    this.ensureRow(row1).set(
      col0,
      `<c r="${a1(row1, col0)}"${sAttr}${cmAttr}${tAttr}><f${fAttr}>${escXml(ooxmlFormula)}</f>${vTag}</c>`,
    )
  }

  setSpillShadow(row1, col0, val, styleId = 0) {
    const sAttr = styleId > 0 ? ` s="${styleId}"` : ''
    if (typeof val === 'string') {
      this.ensureRow(row1).set(
        col0,
        `<!--spill--><c r="${a1(row1, col0)}"${sAttr} t="str"><v>${escXml(val)}</v></c>`,
      )
    } else {
      this.ensureRow(row1).set(
        col0,
        `<!--spill--><c r="${a1(row1, col0)}"${sAttr}><v>${formatNum(val)}</v></c>`,
      )
    }
  }

  addContainsTextCF(sqref, text, dxfId, priority) {
    this.condFormats.push({ sqref, text, dxfId, priority })
  }

  toXml(includeCachedFormulaValues = true) {
    let xml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    if (this.tabColorRgb) {
      xml += `<sheetPr><tabColor rgb="${this.tabColorRgb}"/></sheetPr>`
    }
    if (this.freezeRows > 0) {
      xml +=
        '<sheetViews><sheetView workbookViewId="0">' +
        `<pane ySplit="${this.freezeRows}" topLeftCell="A${this.freezeRows + 1}" activePane="bottomLeft" state="frozen"/>` +
        '</sheetView></sheetViews>'
    }
    if (this.cols.length > 0) {
      xml += '<cols>'
      for (const c of this.cols) {
        xml += `<col min="${c.min}" max="${c.max}" width="${c.width}" customWidth="1"/>`
      }
      xml += '</cols>'
    }
    xml += '<sheetData>'
    const sortedRows = [...this.rows.keys()].sort((a, b) => a - b)
    for (const r of sortedRows) {
      const rowMap = this.rows.get(r)
      const sortedCols = [...rowMap.keys()].sort((a, b) => a - b)
      const htAttr = r === 1 ? ' ht="24" customHeight="1"' : ''
      let rowCellsXml = ''
      for (const c of sortedCols) {
        let cellXml = rowMap.get(c)
        if (cellXml.startsWith('<!--spill-->')) {
          if (!includeCachedFormulaValues) continue
          cellXml = cellXml.slice('<!--spill-->'.length)
        } else if (!includeCachedFormulaValues && cellXml.includes('<f')) {
          cellXml = cellXml
            .replace(/ t="str"/, '')
            .replace(/ t="b"/, '')
            .replace(/<\/f><v>[\s\S]*?<\/v><\/c>$/, '</f></c>')
        }
        rowCellsXml += cellXml
      }
      if (rowCellsXml.length > 0) {
        xml += `<row r="${r}"${htAttr}>${rowCellsXml}</row>`
      }
    }
    xml += '</sheetData>'

    for (const cf of this.condFormats) {
      xml += `<conditionalFormatting sqref="${cf.sqref}">`
      xml += `<cfRule type="containsText" operator="containsText" dxfId="${cf.dxfId}" priority="${cf.priority}" text="${escXml(cf.text)}"/>`
      xml += '</conditionalFormatting>'
    }

    xml += '</worksheet>'
    return xml
  }
}

// Style indices:
// 0: General
// 1: Dark Navy header (bold white on #0F172A, center)
// 2: Section header (bold #1E3A8A on #DBEAFE)
// 3: Label (bold #1F2937 on #F8FAFC, thin border)
// 4: 4-decimal number (0.0000, thin border)
// 5: 2-decimal number (0.00, thin border)
// 6: Integer (0, thin border)
// 7: Percentage (0.00%, thin border)
// 8: Currency TL ("₺"#,##0.00, thin border)
// 9: Highlighted KPI (bold 0.0000 on #ECFDF5, #065F46 text, thin border)
// 10: Centered text with border
// 11: Bordered text
// 12: Highlighted Currency TL KPI (bold on #ECFDF5, #065F46 text, thin border)
// 13: Highlighted Text KPI (bold on #EFF6FF, #1E3A8A text, thin border)
function buildStylesXml() {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="2">' +
    '<numFmt numFmtId="164" formatCode="0.0000"/>' +
    '<numFmt numFmtId="165" formatCode="&quot;₺&quot;#,##0.00"/>' +
    '</numFmts>' +
    '<fonts count="6">' +
    '<font><sz val="11"/><color rgb="FF111827"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF1F2937"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF065F46"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="7">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFECFDF5"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border>' +
    '<left style="thin"><color rgb="FFCBD5E1"/></left>' +
    '<right style="thin"><color rgb="FFCBD5E1"/></right>' +
    '<top style="thin"><color rgb="FFCBD5E1"/></top>' +
    '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>' +
    '<diagonal/>' +
    '</border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="14">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="2" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="10" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="164" fontId="4" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>' +
    '<xf numFmtId="165" fontId="4" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="5" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '</cellXfs>' +
    // dxfs: 0=RED/ASIM (red), 1=OK/NORMAL (green), 2=DARBOGAZ (amber)
    '<dxfs count="3">' +
    '<dxf><font><b/><color rgb="FF9C0006"/></font><fill><patternFill patternType="solid"><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>' +
    '<dxf><font><b/><color rgb="FF065F46"/></font><fill><patternFill patternType="solid"><bgColor rgb="FFD1FAE5"/></patternFill></fill></dxf>' +
    '<dxf><font><b/><color rgb="FF92400E"/></font><fill><patternFill patternType="solid"><bgColor rgb="FFFEF3C7"/></patternFill></fill></dxf>' +
    '</dxfs>' +
    '</styleSheet>'
  )
}

// ---------------------------------------------------------------------------
// 3. Deterministic Manufacturing Dataset & Exact Reference Calculations
// ---------------------------------------------------------------------------

function buildMeasurements() {
  const operators = ['Ahmet Y.', 'Elif K.', 'Mehmet D.', 'Zeynep A.', 'Murat T.', 'Selin B.']
  const shifts = ['A', 'B', 'C']
  const lines = ['Hat-1', 'Hat-2']

  // Deterministic pseudo-normal variation around 50.00 mm (within [49.89, 50.11])
  // plus 3 intentional out-of-control points (indices 12, 30, 48 -> rows 14, 32, 50)
  const deltas = [
    -0.02, 0.03, 0.01, -0.04, 0.05, -0.01, 0.02, -0.03, 0.04, 0.00,
    -0.02, 0.03, 0.21, -0.01, 0.02, -0.05, 0.01, 0.04, -0.03, 0.02,
    0.00, -0.04, 0.03, -0.01, 0.06, -0.02, 0.01, -0.03, 0.04, -0.01,
    -0.21, 0.02, -0.02, 0.05, -0.04, 0.01, 0.03, -0.02, 0.00, 0.02,
    -0.03, 0.04, -0.01, 0.02, -0.05, 0.03, 0.01, -0.02, 0.19, 0.00,
    -0.04, 0.02, 0.03, -0.01, -0.02, 0.04, 0.01, -0.03, 0.02, -0.01,
  ]
  assert.equal(deltas.length, 60)

  // Assign realistic defect categories and scrap costs (TL).
  // Intentionally make Kaynak Catlagi #1 cost driver, Boyut Sapmasi #2,
  // Yuzey Cizigi #3, Montaj Boslugu #4, Boya Akmasi #5.
  const defectSchedule = new Map([
    // 3 OOC Boyut Sapmasi rows
    [13, ['Boyut Sapmasi', 1450]],
    [31, ['Boyut Sapmasi', 1600]],
    [49, ['Boyut Sapmasi', 1350]],
    // Kaynak Catlagi (high unit scrap cost -> #1 Pareto cost driver)
    [5, ['Kaynak Catlagi', 2400]],
    [17, ['Kaynak Catlagi', 2650]],
    [28, ['Kaynak Catlagi', 2200]],
    [41, ['Kaynak Catlagi', 2800]],
    [54, ['Kaynak Catlagi', 2550]],
    // Yuzey Cizigi (moderate)
    [8, ['Yuzey Cizigi', 620]],
    [22, ['Yuzey Cizigi', 580]],
    [36, ['Yuzey Cizigi', 710]],
    [52, ['Yuzey Cizigi', 640]],
    // Montaj Boslugu (lower)
    [11, ['Montaj Boslugu', 480]],
    [26, ['Montaj Boslugu', 520]],
    [44, ['Montaj Boslugu', 460]],
    // Boya Akmasi (lowest)
    [19, ['Boya Akmasi', 290]],
    [39, ['Boya Akmasi', 310]],
  ])

  const rows = []
  for (let i = 0; i < 60; i++) {
    const sampleNo = i + 1
    const shift = shifts[i % 3]
    const line = i % 2 === 0 ? lines[0] : lines[1]
    const operator = operators[i % operators.length]
    const cap = Number((50 + deltas[i]).toFixed(2))
    const sched = defectSchedule.get(sampleNo)
    const defect = sched ? sched[0] : 'Uygun'
    const scrap = sched ? sched[1] : 0
    const status = cap > 50.15 || cap < 49.85 ? 'RED' : 'OK'
    const dev = Number((cap - 50).toFixed(4))
    const absDev = Math.abs(dev)
    rows.push({ sampleNo, shift, cap, operator, line, scrap, defect, status, dev, absDev })
  }
  return rows
}

function generateIeWorkbook(includeCachedValues = true) {
  const sst = new SharedStrings()
  const USL = 50.15
  const LSL = 49.85
  const NOM = 50.0
  const data = buildMeasurements()

  // Exact SPC calculations
  const n = data.length
  const sumCap = data.reduce((a, r) => a + r.cap, 0)
  const meanCap = sumCap / n
  const varCap = data.reduce((a, r) => a + (r.cap - meanCap) ** 2, 0) / (n - 1)
  const stdCap = Math.sqrt(varCap)
  const minCap = Math.min(...data.map((r) => r.cap))
  const maxCap = Math.max(...data.map((r) => r.cap))
  const rangeCap = maxCap - minCap
  const cp = (USL - LSL) / (6 * stdCap)
  const cpu = (USL - meanCap) / (3 * stdCap)
  const cpl = (meanCap - LSL) / (3 * stdCap)
  const cpk = Math.min(cpu, cpl)
  const oocCount = data.filter((r) => r.status === 'RED').length
  const okCount = data.filter((r) => r.status === 'OK').length
  const oocRate = oocCount / n
  const totalScrap = data.reduce((a, r) => a + r.scrap, 0)
  const redScrap = data.filter((r) => r.status === 'RED').reduce((a, r) => a + r.scrap, 0)
  const hat1ShiftAScrap = data.filter((r) => r.line === 'Hat-1' && r.shift === 'A').reduce((a, r) => a + r.scrap, 0)
  const hat2ShiftBScrap = data.filter((r) => r.line === 'Hat-2' && r.shift === 'B').reduce((a, r) => a + r.scrap, 0)
  const hat1Caps = data.filter((r) => r.line === 'Hat-1').map((r) => r.cap)
  const hat2Caps = data.filter((r) => r.line === 'Hat-2').map((r) => r.cap)
  const hat1RedCaps = data.filter((r) => r.line === 'Hat-1' && r.status === 'RED').map((r) => r.cap)
  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length
  const hat1MeanCap = avg(hat1Caps)
  const hat2MeanCap = avg(hat2Caps)
  const hat1RedMeanCap = avg(hat1RedCaps)
  const shiftAScrap = data.filter((r) => r.shift === 'A').reduce((a, r) => a + r.scrap, 0)
  const shiftBScrap = data.filter((r) => r.shift === 'B').reduce((a, r) => a + r.scrap, 0)
  const shiftCScrap = data.filter((r) => r.shift === 'C').reduce((a, r) => a + r.scrap, 0)
  const spcVerdict = cpk >= 1.33 ? 'YETERLI' : cpk >= 1.0 ? 'SINIRDA' : 'YETERSIZ'

  // Sanity: ensure at least 1 Hat-1 RED row so AVERAGEIFS has no DIV/0
  assert(hat1RedCaps.length >= 1, 'Expected at least 1 Hat-1 RED measurement')
  assert.equal(oocCount, 3, 'Expected exactly 3 intentional out-of-control points')

  // -------------------------------------------------------------------------
  // Sheet 1: SPC_Kalite
  // -------------------------------------------------------------------------
  const sh1 = new SheetBuilder('SPC_Kalite', 'FFDC2626', sst)
  ;[11, 10, 12, 14, 10, 14, 18, 10, 13, 14, 4, 30, 16].forEach((w, idx) => sh1.setColWidth(idx + 1, w))

  const h1 = [
    'Ornek_No', 'Vardiya', 'Cap_mm', 'Operator', 'Hat',
    'Hurda_TL', 'Hata_Turu', 'Durum', 'Sapma_mm', 'Mutlak_Sapma',
  ]
  h1.forEach((lbl, c) => sh1.setText(1, c, lbl, 1))

  data.forEach((row, idx) => {
    const r = idx + 2
    sh1.setNumber(r, 0, row.sampleNo, 6)
    sh1.setText(r, 1, row.shift, 10)
    sh1.setNumber(r, 2, row.cap, 5)
    sh1.setText(r, 3, row.operator, 11)
    sh1.setText(r, 4, row.line, 10)
    sh1.setNumber(r, 5, row.scrap, 8)
    sh1.setText(r, 6, row.defect, 11)
    sh1.setFormula(r, 7, `IF(OR(C${r}>50.15,C${r}<49.85),"RED","OK")`, row.status, 10)
    sh1.setFormula(r, 8, `C${r}-50`, row.dev, 4)
    sh1.setFormula(r, 9, `ABS(I${r})`, row.absDev, 4)
  })

  // SPC KPI Summary Panel (L:M)
  sh1.setText(1, 11, 'SPC & Kalite KPI Ozeti', 1)
  sh1.setText(1, 12, 'Deger', 1)

  const spcInputs = [
    [2, 'USL (Ust Limit, mm)', USL, 5],
    [3, 'LSL (Alt Limit, mm)', LSL, 5],
    [4, 'Nominal Cap (mm)', NOM, 5],
  ]
  for (const [r, lbl, val, st] of spcInputs) {
    sh1.setText(r, 11, lbl, 3)
    sh1.setNumber(r, 12, val, st)
  }

  const spcFormulas = [
    [5, 'Ornek Sayisi (N)', 'COUNT(C2:C61)', n, 6],
    [6, 'Ortalama Cap (mm)', 'AVERAGE(C2:C61)', meanCap, 4],
    [7, 'Std. Sapma (STDEV.S)', '_xlfn.STDEV.S(C2:C61)', stdCap, 4],
    [8, 'Min Cap (mm)', 'MIN(C2:C61)', minCap, 4],
    [9, 'Max Cap (mm)', 'MAX(C2:C61)', maxCap, 4],
    [10, 'Aralik R (mm)', 'M9-M8', rangeCap, 4],
    [11, 'Cp (Surec Yeterliligi)', '(M2-M3)/(6*M7)', cp, 9],
    [12, 'Cpu (Ust Yeterlilik)', '(M2-M6)/(3*M7)', cpu, 4],
    [13, 'Cpl (Alt Yeterlilik)', '(M6-M3)/(3*M7)', cpl, 4],
    [14, 'Cpk (Gercek Yeterlilik)', 'MIN(M12,M13)', cpk, 9],
    [15, 'RED (OOC) Sayisi', 'COUNTIF(H2:H61,"RED")', oocCount, 6],
    [16, 'OK Sayisi', 'COUNTIF(H2:H61,"OK")', okCount, 6],
    [17, 'RED Orani (%)', 'M15/M5', oocRate, 7],
    [18, 'Toplam Hurda (TL)', 'SUM(F2:F61)', totalScrap, 12],
    [19, 'RED Hurda (SUMIF, TL)', 'SUMIF(H2:H61,"RED",F2:F61)', redScrap, 8],
    [20, 'Hat-1 Vardiya A Hurda', 'SUMIFS(F2:F61,E2:E61,"Hat-1",B2:B61,"A")', hat1ShiftAScrap, 8],
    [21, 'Hat-2 Vardiya B Hurda', 'SUMIFS(F2:F61,E2:E61,"Hat-2",B2:B61,"B")', hat2ShiftBScrap, 8],
    [22, 'Hat-1 Ort. Cap (mm)', 'AVERAGEIFS(C2:C61,E2:E61,"Hat-1")', hat1MeanCap, 4],
    [23, 'Hat-2 Ort. Cap (mm)', 'AVERAGEIFS(C2:C61,E2:E61,"Hat-2")', hat2MeanCap, 4],
    [24, 'Hat-1 RED Ort. Cap (mm)', 'AVERAGEIFS(C2:C61,E2:E61,"Hat-1",H2:H61,"RED")', hat1RedMeanCap, 4],
    [25, 'Vardiya A Hurda (TL)', 'SUMIF(B2:B61,"A",F2:F61)', shiftAScrap, 8],
    [26, 'Vardiya B Hurda (TL)', 'SUMIF(B2:B61,"B",F2:F61)', shiftBScrap, 8],
    [27, 'Vardiya C Hurda (TL)', 'SUMIF(B2:B61,"C",F2:F61)', shiftCScrap, 8],
    [28, 'Kalite Degerlendirme', 'IF(M14>=1.33,"YETERLI",IF(M14>=1,"SINIRDA","YETERSIZ"))', spcVerdict, 13],
  ]
  for (const [r, lbl, f, val, st] of spcFormulas) {
    sh1.setText(r, 11, lbl, 3)
    sh1.setFormula(r, 12, f, val, st)
  }

  // Conditional formatting (<dxfs>): RED = red fill/font, OK = green fill/font
  sh1.addContainsTextCF('H2:H61', 'RED', 0, 1)
  sh1.addContainsTextCF('H2:H61', 'OK', 1, 2)

  // -------------------------------------------------------------------------
  // Sheet 2: Uretim_LP
  // -------------------------------------------------------------------------
  const sh2 = new SheetBuilder('Uretim_LP', 'FF2563EB', sst)
  ;[26, 14, 14, 14, 14, 14, 4, 18, 16, 14, 14].forEach((w, idx) => sh2.setColWidth(idx + 1, w))

  const lpHeaders = ['Parametre / Kaynak', 'P1_Valf', 'P2_Pompa', 'P3_Sensor', 'P4_Reduktor', 'Birim']
  lpHeaders.forEach((lbl, c) => sh2.setText(1, c, lbl, 1))

  const profit = [450, 780, 320, 1150]
  const qty = [60, 45, 80, 25]
  const cnc = [2.0, 3.5, 1.0, 5.0]
  const asm = [1.5, 2.5, 1.2, 4.0]
  const qc = [0.5, 1.0, 0.8, 1.5]
  const mat = [3.2, 6.5, 1.4, 9.8]

  const lpRows = [
    [2, 'Birim Kar (TL)', profit, 'TL/adet', 8],
    [3, 'Planlanan Adet', qty, 'adet', 6],
    [4, 'CNC Saati / Adet', cnc, 'saat', 5],
    [5, 'Montaj Saati / Adet', asm, 'saat', 5],
    [6, 'Kalite Kontrol (QC) / Adet', qc, 'saat', 5],
    [7, 'Hammadde / Adet', mat, 'kg', 5],
  ]
  for (const [r, lbl, vals, unit, st] of lpRows) {
    sh2.setText(r, 0, lbl, 3)
    vals.forEach((v, idx) => sh2.setNumber(r, idx + 1, v, st))
    sh2.setText(r, 5, unit, 10)
  }

  const dot = (a, b) => a.reduce((acc, v, i) => acc + v * b[i], 0)
  const lpProfit = dot(profit, qty)
  const totalUnits = qty.reduce((a, b) => a + b, 0)

  const resources = [
    { name: 'CNC Tezgahi (saat)', srcRow: 4, vec: cnc, cap: 500 },
    { name: 'Montaj Hatti (saat)', srcRow: 5, vec: asm, cap: 440 },
    { name: 'Kalite Kontrol (saat)', srcRow: 6, vec: qc, cap: 220 },
    { name: 'Hammadde (kg)', srcRow: 7, vec: mat, cap: 1000 },
  ]

  sh2.setText(10, 0, 'Kisit / Kaynak', 1)
  sh2.setText(10, 1, 'Kullanilan', 1)
  sh2.setText(10, 2, 'Kapasite', 1)
  sh2.setText(10, 3, 'Kullanim (%)', 1)
  sh2.setText(10, 4, 'Bosluk (Slack)', 1)
  sh2.setText(10, 5, 'Durum', 1)

  const resStats = resources.map((res, idx) => {
    const r = 11 + idx
    const used = dot(res.vec, qty)
    const util = used / res.cap
    const slack = res.cap - used
    const flag = used > res.cap ? 'ASIM' : util >= 0.95 ? 'DARBOGAZ' : 'NORMAL'
    sh2.setText(r, 0, res.name, 3)
    sh2.setFormula(r, 1, `SUMPRODUCT(B${res.srcRow}:E${res.srcRow},B$3:E$3)`, used, 5)
    sh2.setNumber(r, 2, res.cap, 5)
    sh2.setFormula(r, 3, `B${r}/C${r}`, util, 7)
    sh2.setFormula(r, 4, `C${r}-B${r}`, slack, 5)
    sh2.setFormula(r, 5, `IF(B${r}>C${r},"ASIM",IF(B${r}/C${r}>=0.95,"DARBOGAZ","NORMAL"))`, flag, 10)
    return { ...res, used, util, slack, flag }
  })

  sh2.addContainsTextCF('F11:F14', 'ASIM', 0, 1)
  sh2.addContainsTextCF('F11:F14', 'DARBOGAZ', 2, 2)
  sh2.addContainsTextCF('F11:F14', 'NORMAL', 1, 3)

  const maxUtil = Math.max(...resStats.map((x) => x.util))
  const bottleneckName = resStats.find((x) => x.util === maxUtil).name
  const overflowCount = resStats.filter((x) => x.flag === 'ASIM').length
  const bottleneckCount = resStats.filter((x) => x.flag === 'DARBOGAZ').length

  sh2.setText(16, 0, 'LP Ozet KPI', 1)
  sh2.setText(16, 1, 'Deger', 1)
  const lpKpis = [
    [17, 'Toplam Planlanan Kar (TL)', 'SUMPRODUCT(B2:E2,B3:E3)', lpProfit, 12],
    [18, 'Toplam Uretim Adedi', 'SUM(B3:E3)', totalUnits, 6],
    [19, 'En Yuksek Kullanim (%)', 'MAX(D11:D14)', maxUtil, 7],
    [20, 'Darbogaz Kaynak', 'INDEX(A11:A14,MATCH(MAX(D11:D14),D11:D14,0))', bottleneckName, 13],
    [21, 'ASIM Sayisi', 'COUNTIF(F11:F14,"ASIM")', overflowCount, 6],
    [22, 'DARBOGAZ Sayisi', 'COUNTIF(F11:F14,"DARBOGAZ")', bottleneckCount, 6],
  ]
  for (const [r, lbl, f, val, st] of lpKpis) {
    sh2.setText(r, 0, lbl, 3)
    sh2.setFormula(r, 1, f, val, st)
  }

  // Right-side Product Profitability Breakdown (H:K) to exercise wide horizontal scrolling
  sh2.setText(1, 7, 'Urun', 1)
  sh2.setText(1, 8, 'Kar Katkisi (TL)', 1)
  sh2.setText(1, 9, 'Kar Payi (%)', 1)
  sh2.setText(1, 10, 'CNC Yuku (%)', 1)
  const prodNames = ['P1_Valf', 'P2_Pompa', 'P3_Sensor', 'P4_Reduktor']
  const prodCols = ['B', 'C', 'D', 'E']
  prodNames.forEach((pn, idx) => {
    const r = 2 + idx
    const col = prodCols[idx]
    const contrib = profit[idx] * qty[idx]
    const share = contrib / lpProfit
    const cncShare = (cnc[idx] * qty[idx]) / resStats[0].used
    sh2.setText(r, 7, pn, 3)
    sh2.setFormula(r, 8, `${col}2*${col}3`, contrib, 8)
    sh2.setFormula(r, 9, `I${r}/$B$17`, share, 7)
    sh2.setFormula(r, 10, `(${col}4*${col}3)/$B$11`, cncShare, 7)
  })
  sh2.setText(6, 7, 'Toplam', 2)
  sh2.setFormula(6, 8, 'SUM(I2:I5)', lpProfit, 12)
  sh2.setFormula(6, 9, 'SUM(J2:J5)', 1, 7)
  sh2.setFormula(6, 10, 'SUM(K2:K5)', 1, 7)

  // -------------------------------------------------------------------------
  // Sheet 3: Pareto_KPI
  // -------------------------------------------------------------------------
  const sh3 = new SheetBuilder('Pareto_KPI', 'FF059669', sst)
  ;[26, 16, 18, 16, 4, 20, 14, 16, 15, 13].forEach((w, idx) => sh3.setColWidth(idx + 1, w))

  // Left table: unsorted defect breakdown (COUNTIFS / SUMIFS)
  sh3.setText(1, 0, 'Hata_Turu', 1)
  sh3.setText(1, 1, 'Adet (COUNTIFS)', 1)
  sh3.setText(1, 2, 'Hurda_TL (SUMIFS)', 1)
  sh3.setText(1, 3, 'Maliyet_Payi (%)', 1)

  const defectOrder = ['Boyut Sapmasi', 'Yuzey Cizigi', 'Kaynak Catlagi', 'Montaj Boslugu', 'Boya Akmasi']
  const defectRows = defectOrder.map((name) => {
    const matching = data.filter((x) => x.defect === name)
    return {
      name,
      count: matching.length,
      cost: matching.reduce((a, x) => a + x.scrap, 0),
    }
  })

  defectRows.forEach((d, idx) => {
    const r = idx + 2
    sh3.setText(r, 0, d.name, 3)
    sh3.setFormula(r, 1, `COUNTIFS(SPC_Kalite!G2:G61,A${r})`, d.count, 6)
    sh3.setFormula(r, 2, `SUMIFS(SPC_Kalite!F2:F61,SPC_Kalite!G2:G61,A${r})`, d.cost, 8)
    sh3.setFormula(r, 3, `C${r}/$B$10`, d.cost / totalScrap, 7)
  })

  // Right table: Dynamic Array =SORT(A2:C6,3,-1) + Cumulative % + ABC Classification
  const sortedDefects = [...defectRows].sort((a, b) => b.cost - a.cost)
  sh3.setText(1, 5, 'Sirali_Hata (SORT)', 1)
  sh3.setText(1, 6, 'Adet', 1)
  sh3.setText(1, 7, 'Hurda_TL', 1)
  sh3.setText(1, 8, 'Kumulatif (%)', 1)
  sh3.setText(1, 9, 'ABC_Sinifi', 1)

  let cumCost = 0
  sortedDefects.forEach((d, idx) => {
    const r = idx + 2
    cumCost += d.cost
    const cumPct = cumCost / totalScrap
    const abc = cumPct <= 0.8 ? 'A' : cumPct <= 0.95 ? 'B' : 'C'
    if (idx === 0) {
      sh3.setFormula(r, 5, '_xlfn._xlws.SORT(A2:C6,3,-1)', d.name, 11, { arrayRef: 'F2:H6' })
      sh3.setSpillShadow(r, 6, d.count, 6)
      sh3.setSpillShadow(r, 7, d.cost, 8)
    } else {
      sh3.setSpillShadow(r, 5, d.name, 11)
      sh3.setSpillShadow(r, 6, d.count, 6)
      sh3.setSpillShadow(r, 7, d.cost, 8)
    }
    sh3.setFormula(r, 8, `SUM($H$2:H${r})/$B$10`, cumPct, 7)
    sh3.setFormula(r, 9, `IF(I${r}<=0.8,"A",IF(I${r}<=0.95,"B","C"))`, abc, 10)
  })

  sh3.addContainsTextCF('J2:J6', 'A', 0, 1)
  sh3.addContainsTextCF('J2:J6', 'B', 2, 2)
  sh3.addContainsTextCF('J2:J6', 'C', 1, 3)

  // Bottom Executive Cross-Sheet KPI Summary
  const topDefect = sortedDefects[0]
  const totalDefects = defectRows.reduce((a, d) => a + d.count, 0)
  const uygunCount = data.filter((x) => x.defect === 'Uygun').length

  sh3.setText(9, 0, 'Yonetici KPI Ozeti', 1)
  sh3.setText(9, 1, 'Deger', 1)
  sh3.setText(9, 2, 'Formul / Kaynak', 1)

  const kpiRows = [
    [10, 'Toplam Hurda Maliyeti (TL)', 'SUM(SPC_Kalite!F:F)', totalScrap, 12, 'Cross-sheet tam sutun SUM'],
    [11, 'Uygun Urun Sayisi', 'COUNTIFS(SPC_Kalite!G2:G61,"Uygun")', uygunCount, 6, 'SPC_Kalite!G2:G61 COUNTIFS'],
    [12, 'Toplam Hata Sayisi', 'SUM(B2:B6)', totalDefects, 6, '5 hata kategorisi toplami'],
    [13, 'En Yuksek Hurda (TL)', 'MAX(C2:C6)', topDefect.cost, 8, 'MAX maliyet'],
    [14, '#1 Hata (INDEX/MATCH)', 'INDEX(A2:A6,MATCH(MAX(C2:C6),C2:C6,0))', topDefect.name, 13, 'INDEX + MATCH'],
    [15, '#1 Hata (XLOOKUP)', '_xlfn.XLOOKUP(MAX(C2:C6),C2:C6,A2:A6,"YOK")', topDefect.name, 13, 'XLOOKUP'],
    [16, '#1 Hata Adedi (XLOOKUP)', '_xlfn.XLOOKUP(B15,A2:A6,B2:B6,0)', topDefect.count, 6, 'XLOOKUP adet'],
    [17, 'SPC Cpk (Cross-Sheet)', 'SPC_Kalite!M14', cpk, 9, 'SPC_Kalite!M14'],
    [18, 'SPC OOC Sayisi', 'SPC_Kalite!M15', oocCount, 6, 'SPC_Kalite!M15'],
    [19, 'LP Toplam Kar (TL)', 'Uretim_LP!B17', lpProfit, 12, 'Uretim_LP!B17'],
    [20, 'LP Darbogaz Kaynak', 'Uretim_LP!B20', bottleneckName, 13, 'Uretim_LP!B20'],
    [21, 'Hurda / Planlanan Kar (%)', 'B10/B19', totalScrap / lpProfit, 7, 'Kalite kayip orani'],
  ]
  for (const [r, lbl, f, val, st, note] of kpiRows) {
    sh3.setText(r, 0, lbl, 3)
    sh3.setFormula(r, 1, f, val, st)
    sh3.setText(r, 2, note, 11)
  }

  // Package OOXML ZIP entries
  const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const contentTypes =
    xmlHead +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
    '<Override PartName="/xl/metadata.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '</Types>'

  const rootRels =
    xmlHead +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>'

  const workbookXml =
    xmlHead +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets>' +
    '<sheet name="SPC_Kalite" sheetId="1" r:id="rId1"/>' +
    '<sheet name="Uretim_LP" sheetId="2" r:id="rId2"/>' +
    '<sheet name="Pareto_KPI" sheetId="3" r:id="rId3"/>' +
    '</sheets>' +
    '<calcPr calcId="191029" fullCalcOnLoad="1"/>' +
    '</workbook>'

  const workbookRels =
    xmlHead +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>' +
    '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
    '<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata" Target="metadata.xml"/>' +
    '</Relationships>'

  const metadataXml =
    xmlHead +
    '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">' +
    '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>' +
    '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{BDBB8CDC-FA1E-496e-A857-3C3F30C029C3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>' +
    '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata>' +
    '</metadata>'

  const zipBuf = buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: buildStylesXml() },
    { name: 'xl/sharedStrings.xml', data: sst.toXml() },
    { name: 'xl/metadata.xml', data: metadataXml },
    { name: 'xl/worksheets/sheet1.xml', data: sh1.toXml(includeCachedValues) },
    { name: 'xl/worksheets/sheet2.xml', data: sh2.toXml(includeCachedValues) },
    { name: 'xl/worksheets/sheet3.xml', data: sh3.toXml(includeCachedValues) },
  ])

  return {
    zipBuf,
    expected: {
      n, meanCap, stdCap, minCap, maxCap, rangeCap, cp, cpu, cpl, cpk,
      oocCount, okCount, oocRate, totalScrap, redScrap,
      hat1ShiftAScrap, hat2ShiftBScrap, hat1MeanCap, hat2MeanCap, hat1RedMeanCap,
      spcVerdict, lpProfit, totalUnits, maxUtil, bottleneckName,
      overflowCount, bottleneckCount, resStats, sortedDefects, topDefect, totalDefects, uygunCount,
    },
  }
}

// ---------------------------------------------------------------------------
// 4. Wasm Verification Harness
// ---------------------------------------------------------------------------

function parseSharedStringsXml(ssXml) {
  const out = []
  const siRe = /<si>[\s\S]*?<t\b[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/si>/g
  let m
  while ((m = siRe.exec(ssXml)) !== null) {
    out.push(
      m[1]
        .replaceAll('&quot;', '"')
        .replaceAll('&gt;', '>')
        .replaceAll('&lt;', '<')
        .replaceAll('&amp;', '&'),
    )
  }
  return out
}

function parseExportedWorksheetCells(sheetXml, sharedStrings) {
  const cells = new Map()
  const errors = []
  let formulaCount = 0

  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
  let m
  while ((m = cellRe.exec(sheetXml)) !== null) {
    const attrs = m[1]
    const inner = m[2] ?? ''
    const rMatch = /\br="([A-Z]+\d+)"/.exec(attrs)
    if (!rMatch) continue
    const ref = rMatch[1]
    const tMatch = /\bt="([^"]+)"/.exec(attrs)
    const cellType = tMatch ? tMatch[1] : ''
    const fMatch = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(inner)
    const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
    const formula = fMatch ? fMatch[1] : null
    const rawV = vMatch ? vMatch[1] : null
    if (formula !== null) formulaCount++

    let value = null
    if (cellType === 's' && rawV !== null) {
      value = sharedStrings[Number(rawV)] ?? ''
    } else if (cellType === 'str' || cellType === 'e') {
      value = rawV ?? ''
    } else if (cellType === 'b') {
      value = rawV === '1'
    } else if (rawV !== null) {
      value = Number(rawV)
    }

    if (
      cellType === 'e' ||
      (typeof value === 'string' &&
        /^#(REF!|NAME\?|VALUE!|PARSE!|CYCLE!|DIV\/0!|NUM!|N\/A|SPILL!)/.test(value))
    ) {
      errors.push({ ref, formula, value })
    }
    cells.set(ref, { ref, cellType, formula, value, rawV })
  }
  return { cells, errors, formulaCount }
}

function assertClose(actual, expected, tol, label) {
  assert.equal(typeof actual, 'number', `${label}: expected numeric value, got ${JSON.stringify(actual)}`)
  assert(Number.isFinite(actual), `${label}: non-finite ${actual}`)
  const diff = Math.abs(actual - expected)
  assert(diff <= tol, `${label}: actual=${actual} vs expected=${expected} (|diff|=${diff} > tol=${tol})`)
}

const t0 = Date.now()
const { zipBuf: fullXlsx, expected } = generateIeWorkbook(true)
const { zipBuf: uncachedXlsx } = generateIeWorkbook(false)

mkdirSync(dirname(outXlsxPath), { recursive: true })
writeFileSync(outXlsxPath, fullXlsx)

const wasmBytes = readFileSync(wasmPath)
const wasmModule = new WebAssembly.Module(wasmBytes)
assert.equal(WebAssembly.Module.imports(wasmModule).length, 0, 'surface.wasm must have 0 imports')
const instance = new WebAssembly.Instance(wasmModule, {})
const e = instance.exports
if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors()

const decoder = new TextDecoder('utf-8')
const HEADER_WORDS = 32
const HEADER_BYTES = HEADER_WORDS * 4

function alloc(n) {
  const ptr = e.blood_alloc(Math.max(1, n), 16) >>> 0
  assert(ptr > 0, `blood_alloc(${n}) failed`)
  return ptr
}

function withBytes(data, fn) {
  const size = Math.max(1, data.length)
  const ptr = alloc(size)
  try {
    if (data.length > 0) new Uint8Array(e.memory.buffer, ptr, data.length).set(data)
    return fn(ptr, data.length)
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

const handle = e.open_surface(1280, 800, 1)
assert(handle !== 0n, 'open_surface failed')
const hdrPtr = alloc(HEADER_BYTES)

try {
  // Pass A: uncached workbook forces Wasm to compute every single cell from scratch
  const uncachedRows = withBytes(uncachedXlsx, (ptr, len) => e.sheet_import_xlsx(handle, ptr, len) >>> 0)
  assert.equal(uncachedRows, 61, `Uncached import expected 61 rows, got ${uncachedRows}`)
  const uncachedFlags = e.sheet_import_report_flags(handle) >>> 0
  const uncachedReport = copyOutText(e.sheet_import_report_len, e.sheet_import_report_copy, handle)
  assert.equal(uncachedFlags, 0, `Uncached import flags=${uncachedFlags}: ${uncachedReport}`)

  const stepOk = e.step_surface(handle, 2_000_000n, 0, 0, 0, 0, hdrPtr, HEADER_WORDS) >>> 0
  assert(stepOk > 0, 'step_surface failed')

  const exportedBytes = copyOutBytes(e.sheet_export_xlsx_len, e.sheet_export_xlsx_copy, handle)
  const zipParts = readZip(Buffer.from(exportedBytes))
  const ssList = parseSharedStringsXml(zipParts.get('xl/sharedStrings.xml').toString('utf8'))

  const s1 = parseExportedWorksheetCells(zipParts.get('xl/worksheets/sheet1.xml').toString('utf8'), ssList)
  const s2 = parseExportedWorksheetCells(zipParts.get('xl/worksheets/sheet2.xml').toString('utf8'), ssList)
  const s3 = parseExportedWorksheetCells(zipParts.get('xl/worksheets/sheet3.xml').toString('utf8'), ssList)

  assert.deepEqual(s1.errors, [], `SPC_Kalite formula errors: ${JSON.stringify(s1.errors)}`)
  assert.deepEqual(s2.errors, [], `Uretim_LP formula errors: ${JSON.stringify(s2.errors)}`)
  assert.deepEqual(s3.errors, [], `Pareto_KPI formula errors: ${JSON.stringify(s3.errors)}`)

  // Pass B: import the saved disk file (with cached <v>) and verify AuditFlags == 0x0
  const diskBytes = readFileSync(outXlsxPath)
  const diskRows = withBytes(diskBytes, (ptr, len) => e.sheet_import_xlsx(handle, ptr, len) >>> 0)
  assert.equal(diskRows, 61, `Disk import expected 61 rows, got ${diskRows}`)
  const diskFlags = e.sheet_import_report_flags(handle) >>> 0
  const diskReport = copyOutText(e.sheet_import_report_len, e.sheet_import_report_copy, handle)
  assert.equal(diskFlags, 0, `Disk import AuditFlags=0x${diskFlags.toString(16)}: ${diskReport}`)

  // Verify conditional formatting <dxfs> round-trip
  const stylesOut = zipParts.get('xl/styles.xml').toString('utf8')
  const sheet1Out = zipParts.get('xl/worksheets/sheet1.xml').toString('utf8')
  assert(stylesOut.includes('<dxfs count="3">'), 'Expected 3 <dxf> entries preserved on XLSX export')
  assert(sheet1Out.includes('<conditionalFormatting sqref="H2:H61">'), 'Expected CF preserved on SPC_Kalite')

  const w1 = s1.cells
  const w2 = s2.cells
  const w3 = s3.cells
  const TOL = 1e-8

  assertClose(w1.get('M5').value, expected.n, TOL, 'SPC N')
  assertClose(w1.get('M6').value, expected.meanCap, TOL, 'SPC Mean')
  assertClose(w1.get('M7').value, expected.stdCap, TOL, 'SPC STDEV.S')
  assertClose(w1.get('M8').value, expected.minCap, TOL, 'SPC Min')
  assertClose(w1.get('M9').value, expected.maxCap, TOL, 'SPC Max')
  assertClose(w1.get('M11').value, expected.cp, TOL, 'SPC Cp')
  assertClose(w1.get('M14').value, expected.cpk, TOL, 'SPC Cpk')
  assertClose(w1.get('M15').value, expected.oocCount, TOL, 'SPC OOC count')
  assertClose(w1.get('M18').value, expected.totalScrap, TOL, 'SPC total scrap')
  assertClose(w1.get('M19').value, expected.redScrap, TOL, 'SPC RED scrap SUMIF')
  assertClose(w1.get('M20').value, expected.hat1ShiftAScrap, TOL, 'SPC Hat-1 Shift A SUMIFS')
  assertClose(w1.get('M22').value, expected.hat1MeanCap, TOL, 'SPC Hat-1 AVERAGEIFS')
  assertClose(w1.get('M24').value, expected.hat1RedMeanCap, TOL, 'SPC Hat-1 RED AVERAGEIFS')
  assert.equal(w1.get('M28').value, expected.spcVerdict, 'SPC verdict')

  assertClose(w2.get('B11').value, 482.5, TOL, 'LP CNC used')
  assert.equal(w2.get('F11').value, 'DARBOGAZ', 'LP CNC flag')
  assert.equal(w2.get('F12').value, 'NORMAL', 'LP Montaj flag')
  assertClose(w2.get('B17').value, expected.lpProfit, TOL, 'LP profit SUMPRODUCT')
  assert.equal(w2.get('B20').value, expected.bottleneckName, 'LP bottleneck INDEX/MATCH')

  assertClose(w3.get('B10').value, expected.totalScrap, TOL, 'Pareto cross-sheet SUM(F:F)')
  assertClose(w3.get('B11').value, expected.uygunCount, TOL, 'Pareto Uygun COUNTIFS')
  assert.equal(w3.get('F2').value, expected.topDefect.name, 'Pareto SORT #1 defect')
  assertClose(w3.get('H2').value, expected.topDefect.cost, TOL, 'Pareto SORT #1 cost')
  assertClose(w3.get('I6').value, 1.0, TOL, 'Pareto final cumulative % = 100%')
  assert.equal(w3.get('B14').value, expected.topDefect.name, 'Pareto #1 INDEX/MATCH')
  assert.equal(w3.get('B15').value, expected.topDefect.name, 'Pareto #1 XLOOKUP')
  assertClose(w3.get('B16').value, expected.topDefect.count, TOL, 'Pareto #1 count XLOOKUP')
  assertClose(w3.get('B17').value, expected.cpk, TOL, 'Pareto cross-sheet Cpk')
  assertClose(w3.get('B19').value, expected.lpProfit, TOL, 'Pareto cross-sheet LP profit')
  assert.equal(w3.get('B20').value, expected.bottleneckName, 'Pareto cross-sheet bottleneck')

  const totalFormulas = s1.formulaCount + s2.formulaCount + s3.formulaCount
  const elapsedMs = Date.now() - t0

  console.log('======================================================================')
  console.log('BLOODSHEET INDUSTRIAL ENGINEERING WORKBOOK VERIFICATION PASSED')
  console.log('======================================================================')
  console.log(`Workbook   : ${outXlsxPath} (${diskBytes.length} bytes, 3 sheets)`)
  console.log(`Formulas   : ${totalFormulas} total (${s1.formulaCount} SPC_Kalite + ${s2.formulaCount} Uretim_LP + ${s3.formulaCount} Pareto_KPI)`)
  console.log(`Errors     : 0`)
  console.log(`AuditFlags : 0x${diskFlags.toString(16)}`)
  console.log(`Elapsed    : ${elapsedMs} ms`)
  console.log('----------------------------------------------------------------------')
  console.log(`[SPC_Kalite] N=${expected.n}, Mean=${expected.meanCap.toFixed(4)} mm, Std=${expected.stdCap.toFixed(4)} mm`)
  console.log(`  Min=${expected.minCap.toFixed(2)} mm, Max=${expected.maxCap.toFixed(2)} mm, Range=${expected.rangeCap.toFixed(2)} mm`)
  console.log(`  Cp=${expected.cp.toFixed(4)}, Cpu=${expected.cpu.toFixed(4)}, Cpl=${expected.cpl.toFixed(4)}, Cpk=${expected.cpk.toFixed(4)} (${expected.spcVerdict})`)
  console.log(`  OOC (RED) Count=${expected.oocCount}, OK Count=${expected.okCount}, OOC Rate=${(expected.oocRate * 100).toFixed(2)}%`)
  console.log(`  Total Scrap=${expected.totalScrap} TL, RED Scrap=${expected.redScrap} TL`)
  console.log(`[Uretim_LP] Total Profit=${expected.lpProfit} TL, Units=${expected.totalUnits}`)
  console.log(`  Max Util=${(expected.maxUtil * 100).toFixed(2)}%, Bottleneck=${expected.bottleneckName}`)
  for (const rs of expected.resStats) {
    console.log(`  - ${rs.name}: ${rs.used} / ${rs.cap} (${(rs.util * 100).toFixed(2)}%) slack=${rs.slack} [${rs.flag}]`)
  }
  console.log(`[Pareto_KPI] Cross-sheet SUM(F:F)=${expected.totalScrap} TL, #1 Defect=${expected.topDefect.name} (${expected.topDefect.cost} TL, ${expected.topDefect.count} adet)`)
  let cum = 0
  for (const d of expected.sortedDefects) {
    cum += d.cost
    const pct = (cum / expected.totalScrap) * 100
    console.log(`  - ${d.name}: ${d.count} adet, ${d.cost} TL, cum=${pct.toFixed(2)}%`)
  }
} finally {
  e.blood_free(hdrPtr, HEADER_BYTES)
  e.close_surface(handle)
}
