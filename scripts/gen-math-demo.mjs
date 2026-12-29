// Pure-Node Turkish Applied Mathematics & Numerical Analysis .xlsx generator
// and BloodSheet Wasm verification script.
// Uses only Node built-ins: node:fs, node:path, node:zlib, node:assert/strict.
// Run from repository root:
//   node scripts/gen-math-demo.mjs

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import assert from 'node:assert/strict'

const outXlsxPath = resolve('examples/matematikci_sayisal_analiz.xlsx')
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
    const flags = 0x0800 // UTF-8 entry paths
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
    this.rows = new Map() // row1 -> Map(col0 -> cellXml)
    this.cols = [] // { min, max, width }
    this.freezeRows = 1
    this.condFormats = [] // { sqref, type, operator, dxfId, priority, formula1, formula2 }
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
    const tAttr = opts.boolVal ? ' t="b"' : ''
    let vTag = ''
    if (cachedVal !== undefined && cachedVal !== null) {
      vTag = opts.boolVal ? `<v>${cachedVal ? 1 : 0}</v>` : `<v>${formatNum(cachedVal)}</v>`
    }
    this.ensureRow(row1).set(
      col0,
      `<c r="${a1(row1, col0)}"${sAttr}${cmAttr}${tAttr}><f${fAttr}>${escXml(ooxmlFormula)}</f>${vTag}</c>`,
    )
  }

  setSpillShadowNumber(row1, col0, num, styleId = 0) {
    const sAttr = styleId > 0 ? ` s="${styleId}"` : ''
    this.ensureRow(row1).set(col0, `<!--spill--><c r="${a1(row1, col0)}"${sAttr}><v>${formatNum(num)}</v></c>`)
  }

  addCondFormat(cf) {
    this.condFormats.push(cf)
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
          cellXml = cellXml.replace(/<\/f><v>[^<]*<\/v><\/c>$/, '</f></c>')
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
      xml += `<cfRule type="${cf.type}" operator="${cf.operator}" dxfId="${cf.dxfId}" priority="${cf.priority}">`
      xml += `<formula>${escXml(cf.formula1)}</formula>`
      if (cf.formula2 !== undefined) {
        xml += `<formula>${escXml(cf.formula2)}</formula>`
      }
      xml += '</cfRule></conditionalFormatting>'
    }

    xml += '</worksheet>'
    return xml
  }
}

function formatNum(v) {
  if (Object.is(v, -0) || Math.abs(v) === 0) return '0'
  return Number(v).toPrecision(15).replace(/\.?0+$/, '').replace(/(\.\d*?)0+(e[+-]?\d+)$/i, '$1$2').replace(/\.(e[+-]?\d+)$/i, '$1')
}

// Style indices in buildStylesXml():
// 0: General default
// 1: Dark Navy Table Header (bold white on #0F172A, centered)
// 2: Section Card Header (bold #1E3A8A on #DBEAFE)
// 3: Metric Label (bold #1F2937 on #F8FAFC, thin border)
// 4: Scientific / 6-decimal Number (0.000000, thin border)
// 5: Standard 2-decimal Number (0.00, thin border)
// 6: Integer (0, thin border)
// 7: Percentage (0.00%, thin border)
// 8: Turkish Currency ("₺"#,##0.00, thin border)
// 9: Turkish Date (dd.mm.yyyy, thin border)
// 10: Highlighted KPI Result (bold 0.000000 on #ECFDF5, #065F46 text, thin border)
function buildStylesXml() {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="3">' +
    '<numFmt numFmtId="164" formatCode="0.000000"/>' +
    '<numFmt numFmtId="165" formatCode="&quot;₺&quot;#,##0.00"/>' +
    '<numFmt numFmtId="169" formatCode="dd.mm.yyyy"/>' +
    '</numFmts>' +
    '<fonts count="5">' +
    '<font><sz val="11"/><color rgb="FF111827"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF1F2937"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF065F46"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="6">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFECFDF5"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border>' +
    '<left style="thin"><color auto="1"/></left>' +
    '<right style="thin"><color auto="1"/></right>' +
    '<top style="thin"><color auto="1"/></top>' +
    '<bottom style="thin"><color auto="1"/></bottom>' +
    '<diagonal/>' +
    '</border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="11">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="2" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="10" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="169" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="164" fontId="4" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '</cellXfs>' +
    '<dxfs count="3">' +
    '<dxf><font><color rgb="FF9C0006"/></font><fill><patternFill patternType="solid"><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>' +
    '<dxf><font><color rgb="FF1E40AF"/></font><fill><patternFill patternType="solid"><bgColor rgb="FFDBEAFE"/></patternFill></fill></dxf>' +
    '<dxf><font><color rgb="FF92400E"/></font><fill><patternFill patternType="solid"><bgColor rgb="FFFEF3C7"/></patternFill></fill></dxf>' +
    '</dxfs>' +
    '</styleSheet>'
  )
}

// ---------------------------------------------------------------------------
// 3. Exact Mathematical Reference Computations & Formula Builders
// ---------------------------------------------------------------------------

// Since BloodSheet's cell formula engine omits elementary SIN/COS (even though Math Lab has them),
// we synthesize range-reduced degree-19 Horner polynomials inside =LET(...) using PI(), MOD(), and IF().
// Remainder on |u| <= pi/2 is <= (pi/2)^21 / 21! = 2.56e-16 (~1 ULP of IEEE-754 double precision).
function hornerSinPoly(qVar, uVar) {
  return `${uVar}*(1-${qVar}/6*(1-${qVar}/20*(1-${qVar}/42*(1-${qVar}/72*(1-${qVar}/110*(1-${qVar}/156*(1-${qVar}/210*(1-${qVar}/272*(1-${qVar}/342)))))))))`
}

// Builds an OOXML _xlfn.LET(...) formula for f(t) = 3*sin(4*pi*t) + 1.5*cos(10*pi*t) + 0.4*t
function buildSignalFormulaOoxml(tRef) {
  return (
    `_xlfn.LET(` +
    `_xlpm.pi,PI(),` +
    `_xlpm.wa,MOD(4*_xlpm.pi*${tRef}+_xlpm.pi,2*_xlpm.pi)-_xlpm.pi,` +
    `_xlpm.ua,IF(_xlpm.wa>_xlpm.pi/2,_xlpm.pi-_xlpm.wa,IF(_xlpm.wa<-_xlpm.pi/2,-_xlpm.pi-_xlpm.wa,_xlpm.wa)),` +
    `_xlpm.qa,_xlpm.ua*_xlpm.ua,` +
    `_xlpm.sa,${hornerSinPoly('_xlpm.qa', '_xlpm.ua')},` +
    `_xlpm.wb,MOD(10*_xlpm.pi*${tRef}+1.5*_xlpm.pi,2*_xlpm.pi)-_xlpm.pi,` +
    `_xlpm.ub,IF(_xlpm.wb>_xlpm.pi/2,_xlpm.pi-_xlpm.wb,IF(_xlpm.wb<-_xlpm.pi/2,-_xlpm.pi-_xlpm.wb,_xlpm.wb)),` +
    `_xlpm.qb,_xlpm.ub*_xlpm.ub,` +
    `_xlpm.cb,${hornerSinPoly('_xlpm.qb', '_xlpm.ub')},` +
    `3*_xlpm.sa+1.5*_xlpm.cb+0.4*${tRef})`
  )
}

// Analytical derivative f'(t) = 12*pi*cos(4*pi*t) - 15*pi*sin(10*pi*t) + 0.4
function buildSignalDerivFormulaOoxml(tRef) {
  return (
    `_xlfn.LET(` +
    `_xlpm.pi,PI(),` +
    `_xlpm.wa,MOD(4*_xlpm.pi*${tRef}+1.5*_xlpm.pi,2*_xlpm.pi)-_xlpm.pi,` +
    `_xlpm.ua,IF(_xlpm.wa>_xlpm.pi/2,_xlpm.pi-_xlpm.wa,IF(_xlpm.wa<-_xlpm.pi/2,-_xlpm.pi-_xlpm.wa,_xlpm.wa)),` +
    `_xlpm.qa,_xlpm.ua*_xlpm.ua,` +
    `_xlpm.ca,${hornerSinPoly('_xlpm.qa', '_xlpm.ua')},` +
    `_xlpm.wb,MOD(10*_xlpm.pi*${tRef}+_xlpm.pi,2*_xlpm.pi)-_xlpm.pi,` +
    `_xlpm.ub,IF(_xlpm.wb>_xlpm.pi/2,_xlpm.pi-_xlpm.wb,IF(_xlpm.wb<-_xlpm.pi/2,-_xlpm.pi-_xlpm.wb,_xlpm.wb)),` +
    `_xlpm.qb,_xlpm.ub*_xlpm.ub,` +
    `_xlpm.sb,${hornerSinPoly('_xlpm.qb', '_xlpm.ub')},` +
    `12*_xlpm.pi*_xlpm.ca-15*_xlpm.pi*_xlpm.sb+0.4)`
  )
}

// Exact analytical cumulative integral F(t) = (3/(4*pi))*(1 - cos(4*pi*t)) + (1.5/(10*pi))*sin(10*pi*t) + 0.2*t^2
function buildSignalIntegralFormulaOoxml(tRef) {
  return (
    `_xlfn.LET(` +
    `_xlpm.pi,PI(),` +
    `_xlpm.wa,MOD(4*_xlpm.pi*${tRef}+1.5*_xlpm.pi,2*_xlpm.pi)-_xlpm.pi,` +
    `_xlpm.ua,IF(_xlpm.wa>_xlpm.pi/2,_xlpm.pi-_xlpm.wa,IF(_xlpm.wa<-_xlpm.pi/2,-_xlpm.pi-_xlpm.wa,_xlpm.wa)),` +
    `_xlpm.qa,_xlpm.ua*_xlpm.ua,` +
    `_xlpm.ca,${hornerSinPoly('_xlpm.qa', '_xlpm.ua')},` +
    `_xlpm.wb,MOD(10*_xlpm.pi*${tRef}+_xlpm.pi,2*_xlpm.pi)-_xlpm.pi,` +
    `_xlpm.ub,IF(_xlpm.wb>_xlpm.pi/2,_xlpm.pi-_xlpm.wb,IF(_xlpm.wb<-_xlpm.pi/2,-_xlpm.pi-_xlpm.wb,_xlpm.wb)),` +
    `_xlpm.qb,_xlpm.ub*_xlpm.ub,` +
    `_xlpm.sb,${hornerSinPoly('_xlpm.qb', '_xlpm.ub')},` +
    `(3/(4*_xlpm.pi))*(1-_xlpm.ca)+(1.5/(10*_xlpm.pi))*_xlpm.sb+0.2*${tRef}^2)`
  )
}

// Matching JS math helpers so cached <v> tags match BloodSheet's evaluator within 1e-9
function erfApprox(x) {
  const sign = x < 0 ? -1 : 1
  const ax = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * ax)
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax))
  return sign * y
}

function normPdf(x, mean, sd) {
  const z = (x - mean) / sd
  return Math.exp(-0.5 * z * z) / (sd * Math.sqrt(2 * Math.PI))
}

function normCdf(x, mean, sd) {
  return 0.5 * (1 + erfApprox((x - mean) / (sd * Math.sqrt(2))))
}

function lnGamma(zIn) {
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ]
  if (zIn < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * zIn)) - lnGamma(1 - zIn)
  }
  const zm = zIn - 1
  let x = p[0]
  for (let i = 1; i < 9; i++) x += p[i] / (zm + i)
  const t = zm + 7.5
  return 0.5 * Math.log(2 * Math.PI) + (zm + 0.5) * Math.log(t) - t + Math.log(x)
}

function betacf(a, b, x) {
  const fpmin = 1e-30
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < fpmin) d = fpmin
  d = 1 / d
  let h = d
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m
    const aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < fpmin) d = fpmin
    c = 1 + aa / c
    if (Math.abs(c) < fpmin) c = fpmin
    d = 1 / d
    h *= d * c
    const aa2 = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa2 * d
    if (Math.abs(d) < fpmin) d = fpmin
    c = 1 + aa2 / c
    if (Math.abs(c) < fpmin) c = fpmin
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 3e-10) break
  }
  return h
}

function regIncBeta(a, b, x) {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a
  return 1 - (bt * betacf(b, a, 1 - x)) / b
}

function tDistCdf(x, df) {
  if (x === 0) return 0.5
  const ib = regIncBeta(0.5 * df, 0.5, df / (df + x * x))
  return x > 0 ? 1 - 0.5 * ib : 0.5 * ib
}

function tDist2T(x, df) {
  return regIncBeta(0.5 * df, 0.5, df / (df + x * x))
}

function tInv2T(p, df) {
  const target = 1 - 0.5 * p
  let lo = -1
  let hi = 1
  while (tDistCdf(lo, df) > target) lo *= 2
  while (tDistCdf(hi, df) < target) hi *= 2
  for (let it = 0; it < 110; it++) {
    const mid = 0.5 * (lo + hi)
    if (tDistCdf(mid, df) < target) lo = mid
    else hi = mid
    if (hi - lo < 1e-11 * (1 + Math.abs(mid))) break
  }
  return 0.5 * (lo + hi)
}

function excelDateSerial(y, m, d) {
  // Excel 1900 date system (including historical 1900-02-29 leap-year offset for dates >= 1900-03-01)
  const utcDays = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000)
  return utcDays
}

function computeIrr(cfs, guess = 0.1) {
  let r = guess
  for (let it = 0; it < 100; it++) {
    let f = 0
    let df = 0
    for (let i = 0; i < cfs.length; i++) {
      const p = (1 + r) ** i
      f += cfs[i] / p
      if (i > 0) df -= (i * cfs[i]) / (p * (1 + r))
    }
    if (Math.abs(f) < 1e-9) return r
    const nr = r - f / df
    if (Math.abs(nr - r) < 1e-9) return nr
    r = nr
  }
  return r
}

function computeXnpv(rate, cfs, dates) {
  const d0 = dates[0]
  let acc = 0
  for (let i = 0; i < cfs.length; i++) {
    acc += cfs[i] / (1 + rate) ** ((dates[i] - d0) / 365)
  }
  return acc
}

function computeXirr(cfs, dates, guess = 0.1) {
  const d0 = dates[0]
  let r = guess
  for (let it = 0; it < 100; it++) {
    let f = 0
    let df = 0
    for (let i = 0; i < cfs.length; i++) {
      const t = (dates[i] - d0) / 365
      const denom = (1 + r) ** t
      f += cfs[i] / denom
      df -= (t * cfs[i]) / (denom * (1 + r))
    }
    if (Math.abs(f) < 1e-8) return r
    const nr = r - f / df
    if (Math.abs(nr - r) < 1e-9) return nr
    r = nr
  }
  return r
}

// ---------------------------------------------------------------------------
// 4. Build the 3-Sheet Turkish Applied Mathematics Workbook
// ---------------------------------------------------------------------------

function generateMathWorkbook(includeCachedValues = true) {
  const sst = new SharedStrings()

  // =========================================================================
  // SHEET 1: Sinyal_Analiz
  // Composite harmonic signal: f(t) = 3*sin(2*pi*2*t) + 1.5*cos(2*pi*5*t) + 0.4*t on [0, 1]
  // =========================================================================
  const sh1 = new SheetBuilder('Sinyal_Analiz', 'FF2563EB', sst)
  const sh1Headers = [
    't_i (sn)',
    'f(t_i) Harmonik Sinyal',
    "f'(t_i) Analitik Türev",
    "f'_say(t_i) Merkezi Fark",
    '|Hata| Türev',
    'Yamuk Dilim Alanı',
    'Kümülatif Yamuk İntegral',
    'Analitik İntegral F(t_i)',
    '|Hata| Kümülatif İntegral',
    'f(t_i)^2 Anlık Güç',
  ]
  const sh1Widths = [12, 22, 23, 24, 16, 19, 24, 23, 23, 19, 4, 34, 20]
  sh1Widths.forEach((w, idx) => sh1.setColWidth(idx + 1, w))
  sh1Headers.forEach((h, idx) => sh1.setText(1, idx, h, 1))

  const N = 64
  const dt = 1 / (N - 1)
  const tArr = []
  const fArr = []
  const dfExactArr = []
  const FExactArr = []

  for (let i = 0; i < N; i++) {
    const t = i * dt
    const f = 3 * Math.sin(4 * Math.PI * t) + 1.5 * Math.cos(10 * Math.PI * t) + 0.4 * t
    const df = 12 * Math.PI * Math.cos(4 * Math.PI * t) - 15 * Math.PI * Math.sin(10 * Math.PI * t) + 0.4
    const F =
      (3 / (4 * Math.PI)) * (1 - Math.cos(4 * Math.PI * t)) +
      (1.5 / (10 * Math.PI)) * Math.sin(10 * Math.PI * t) +
      0.2 * t * t
    tArr.push(t)
    fArr.push(f)
    dfExactArr.push(df)
    FExactArr.push(F)
  }

  const dfNumArr = []
  const dfErrArr = []
  const trapSliceArr = []
  const trapCumArr = []
  const intErrArr = []
  const fSqArr = []

  for (let i = 0; i < N; i++) {
    const row = i + 2
    let dfNum
    let dfFormula
    if (i === 0) {
      // 2nd-order 3-point forward difference at left boundary t = 0
      dfNum = (-3 * fArr[0] + 4 * fArr[1] - fArr[2]) / (2 * dt)
      dfFormula = `(-3*B2+4*B3-B4)/(2*$M$3)`
    } else if (i === N - 1) {
      // 2nd-order 3-point backward difference at right boundary t = 1
      dfNum = (3 * fArr[N - 1] - 4 * fArr[N - 2] + fArr[N - 3]) / (2 * dt)
      dfFormula = `(3*B${row}-4*B${row - 1}+B${row - 2})/(2*$M$3)`
    } else {
      // Central finite-difference O(dt^2): (f_{i+1} - f_{i-1}) / (2*dt)
      dfNum = (fArr[i + 1] - fArr[i - 1]) / (2 * dt)
      dfFormula = `(B${row + 1}-B${row - 1})/(2*$M$3)`
    }
    const dfErr = Math.abs(dfNum - dfExactArr[i])
    const slice = i === 0 ? 0 : (fArr[i - 1] + fArr[i]) * 0.5 * dt
    const cum = i === 0 ? 0 : trapCumArr[i - 1] + slice
    const intErr = Math.abs(cum - FExactArr[i])
    const fSq = fArr[i] * fArr[i]

    dfNumArr.push(dfNum)
    dfErrArr.push(dfErr)
    trapSliceArr.push(slice)
    trapCumArr.push(cum)
    intErrArr.push(intErr)
    fSqArr.push(fSq)

    sh1.setFormula(row, 0, `(ROW()-2)/63`, tArr[i], 4)
    sh1.setFormula(row, 1, buildSignalFormulaOoxml(`A${row}`), fArr[i], 4)
    sh1.setFormula(row, 2, buildSignalDerivFormulaOoxml(`A${row}`), dfExactArr[i], 4)
    sh1.setFormula(row, 3, dfFormula, dfNum, 4)
    sh1.setFormula(row, 4, `ABS(D${row}-C${row})`, dfErr, 4)
    if (i === 0) {
      sh1.setNumber(row, 5, 0, 4)
      sh1.setFormula(row, 6, `F2`, 0, 4)
    } else {
      sh1.setFormula(row, 5, `(B${row - 1}+B${row})*0.5*$M$3`, slice, 4)
      sh1.setFormula(row, 6, `G${row - 1}+F${row}`, cum, 4)
    }
    sh1.setFormula(row, 7, buildSignalIntegralFormulaOoxml(`A${row}`), FExactArr[i], 4)
    sh1.setFormula(row, 8, `ABS(G${row}-H${row})`, intErr, 4)
    sh1.setFormula(row, 9, `B${row}^2`, fSq, 4)
  }

  const trapTotal = trapSliceArr.slice(1).reduce((a, b) => a + b, 0)
  const exactTotal = FExactArr[N - 1]
  const totalIntErr = Math.abs(trapTotal - exactTotal)
  const maxCumIntErr = Math.max(...intErrArr)
  const interiorErrs = dfErrArr.slice(1, N - 1)
  const maxCentralFdErr = Math.max(...interiorErrs)
  const maxAllFdErr = Math.max(...dfErrArr)
  const maeCentralFd = interiorErrs.reduce((a, b) => a + b, 0) / interiorErrs.length
  const rmsSignal = Math.sqrt(fSqArr.reduce((a, b) => a + b, 0) / N)
  const peakAbsSignal = Math.max(Math.max(...fArr), Math.abs(Math.min(...fArr)))

  sh1.setText(1, 11, 'Sayısal Analiz Özeti', 1)
  sh1.setText(1, 12, 'Hesaplanan Değer', 1)
  const sh1Summary = [
    ['Örneklem Sayısı (N)', 'COUNT(A2:A65)', N, 6],
    ['Zaman Adımı (dt)', '1/(M2-1)', dt, 4],
    ['Yamuk İntegral Toplamı [0,1]', 'SUM(F3:F65)', trapTotal, 10],
    ['Analitik Tam İntegral [0,1]', 'H65', exactTotal, 10],
    ['Tam Periyot İntegral Hatası', 'ABS(M4-M5)', totalIntErr, 4],
    ['Kümülatif İntegral Maks Hatası', 'MAX(I2:I65)', maxCumIntErr, 4],
    ['Merkezi Fark Maks Hatası (İç)', 'MAX(E3:E64)', maxCentralFdErr, 10],
    ['Tüm Izgara Türev Maks Hatası', 'MAX(E2:E65)', maxAllFdErr, 4],
    ['Merkezi Fark Ort. Mutlak Hata', 'AVERAGE(E3:E64)', maeCentralFd, 4],
    ['RMS Genliği (SQRT/AVERAGE)', 'SQRT(AVERAGE(J2:J65))', rmsSignal, 10],
    ['RMS Doğrulama (SUMPRODUCT)', 'SQRT(SUMPRODUCT(B2:B65,B2:B65)/COUNT(B2:B65))', rmsSignal, 4],
    ['Tepe Mutlak Genlik |f|_max', 'MAX(MAX(B2:B65),ABS(MIN(B2:B65)))', peakAbsSignal, 4],
  ]
  sh1Summary.forEach(([label, formula, val, st], idx) => {
    const r = idx + 2
    sh1.setText(r, 11, label, 3)
    sh1.setFormula(r, 12, formula, val, st)
  })

  // Differential formatting (<dxfs>) conditional formatting rules highlighting peaks & curvature errors
  sh1.addCondFormat({
    sqref: 'B2:B65',
    type: 'cellIs',
    operator: 'greaterThan',
    dxfId: 0,
    priority: 1,
    formula1: '3',
  })
  sh1.addCondFormat({
    sqref: 'B2:B65',
    type: 'cellIs',
    operator: 'lessThan',
    dxfId: 1,
    priority: 2,
    formula1: '-3',
  })
  sh1.addCondFormat({
    sqref: 'E3:E64',
    type: 'cellIs',
    operator: 'greaterThan',
    dxfId: 2,
    priority: 3,
    formula1: '0.8',
  })

  // =========================================================================
  // SHEET 2: Istatistik_Finans
  // 20 paired (X,Y) observations, regression, distributions, LET z-scores,
  // dynamic arrays (SEQUENCE, FILTER, SORT), and NPV / IRR / XNPV / XIRR
  // =========================================================================
  const sh2 = new SheetBuilder('Istatistik_Finans', 'FF059669', sst)
  const sh2Widths = [12, 14, 18, 16, 15, 18, 13, 32, 18, 4, 13, 15, 15, 4, 17, 17, 4, 14, 14, 18]
  sh2Widths.forEach((w, idx) => sh2.setColWidth(idx + 1, w))

  const xs = [1.5, 2.0, 2.8, 3.4, 4.1, 4.9, 5.5, 6.2, 7.0, 7.6, 8.3, 9.1, 9.8, 10.4, 11.2, 11.9, 12.5, 13.3, 14.0, 14.8]
  const ys = [16.9, 17.1, 20.4, 20.5, 23.6, 24.1, 27.2, 27.3, 30.8, 30.7, 33.9, 34.4, 37.6, 37.5, 41.1, 41.2, 44.3, 44.6, 47.9, 48.3]
  const nObs = xs.length

  const obsHeaders = [
    'X Gözlem',
    'Y Yanıt',
    'LET Z-Skoru',
    'Regresyon Y_şapka',
    'Artık (e_i)',
    'Normal KDF Φ(z)',
    'Y>=30 Filtre',
  ]
  obsHeaders.forEach((h, idx) => sh2.setText(1, idx, h, 1))

  const meanX = xs.reduce((a, b) => a + b, 0) / nObs
  const meanY = ys.reduce((a, b) => a + b, 0) / nObs
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (let i = 0; i < nObs; i++) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  const slope = sxy / sxx
  const intercept = meanY - slope * meanX
  const correl = sxy / Math.sqrt(sxx * syy)
  const rsq = correl * correl
  const sdX = Math.sqrt(sxx / (nObs - 1))
  const sdY = Math.sqrt(syy / (nObs - 1))
  const sortedY = [...ys].sort((a, b) => a - b)
  const medianY = 0.5 * (sortedY[nObs / 2 - 1] + sortedY[nObs / 2])
  let ssRes = 0
  let m3 = 0
  let m4 = 0
  for (let i = 0; i < nObs; i++) {
    const yHat = slope * xs[i] + intercept
    const e = ys[i] - yHat
    ssRes += e * e
    const z = (ys[i] - meanY) / sdY
    m3 += z ** 3
    m4 += z ** 4
  }
  const steyx = Math.sqrt(ssRes / (nObs - 2))
  const skewY = (nObs / ((nObs - 1) * (nObs - 2))) * m3
  const kurtY =
    ((nObs * (nObs + 1)) / ((nObs - 1) * (nObs - 2) * (nObs - 3))) * m4 -
    (3 * (nObs - 1) * (nObs - 1)) / ((nObs - 2) * (nObs - 3))
  const confT = (tInv2T(0.05, nObs - 1) * sdY) / Math.sqrt(nObs)
  const normPeakPdf = normPdf(meanY, meanY, sdY)
  const slopeTStat = Math.abs(correl) * Math.sqrt((nObs - 2) / (1 - rsq))
  const tDistSample = tDistCdf(2.1, nObs - 2)
  const slopePVal = tDist2T(slopeTStat, nObs - 2)

  const zScores = []
  for (let i = 0; i < nObs; i++) {
    const row = i + 2
    const z = (ys[i] - meanY) / sdY
    const yHat = slope * xs[i] + intercept
    const res = ys[i] - yHat
    const cdf = normCdf(z, 0, 1)
    const isHigh = ys[i] >= 30
    zScores.push(z)

    sh2.setNumber(row, 0, xs[i], 5)
    sh2.setNumber(row, 1, ys[i], 5)
    // Exact requested LET formula at C2, anchored range for C3:C21
    const rangeRef = i === 0 ? 'B2:B21' : '$B$2:$B$21'
    sh2.setFormula(
      row,
      2,
      `_xlfn.LET(_xlpm.mu,AVERAGE(${rangeRef}),_xlpm.sd,_xlfn.STDEV.S(${rangeRef}),(B${row}-_xlpm.mu)/_xlpm.sd)`,
      z,
      4,
    )
    sh2.setFormula(row, 3, `$I$2*A${row}+$I$3`, yHat, 4)
    sh2.setFormula(row, 4, `B${row}-D${row}`, res, 4)
    sh2.setFormula(row, 5, `_xlfn.NORM.DIST(C${row},0,1,TRUE)`, cdf, 4)
    sh2.setFormula(row, 6, `B${row}>=30`, isHigh, 0, { boolVal: true })
  }

  sh2.setText(1, 7, 'Regresyon ve Dağılım İstatistikleri', 1)
  sh2.setText(1, 8, 'Değer', 1)
  const sh2Stats = [
    ['Doğrusal Eğim (SLOPE)', 'SLOPE(B2:B21,A2:A21)', slope, 10],
    ['Y-Kesme Noktası (INTERCEPT)', 'INTERCEPT(B2:B21,A2:A21)', intercept, 10],
    ['Pearson Korelasyon (CORREL)', 'CORREL(B2:B21,A2:A21)', correl, 4],
    ['Belirlilik Katsayısı R² (RSQ)', 'RSQ(B2:B21,A2:A21)', rsq, 10],
    ['R² Doğrulama (CORREL^2)', 'CORREL(B2:B21,A2:A21)^2', rsq, 4],
    ['Tahmin Std. Hatası (STEYX)', 'STEYX(B2:B21,A2:A21)', steyx, 4],
    ['Y Aritmetik Ortalama (AVERAGE)', 'AVERAGE(B2:B21)', meanY, 5],
    ['Y Ortanca (MEDIAN)', 'MEDIAN(B2:B21)', medianY, 5],
    ['Y Örneklem Std. Sapma (STDEV.S)', '_xlfn.STDEV.S(B2:B21)', sdY, 4],
    ['X Örneklem Std. Sapma (STDEV.S)', '_xlfn.STDEV.S(A2:A21)', sdX, 4],
    ['Y Çarpıklık (SKEW)', 'SKEW(B2:B21)', skewY, 4],
    ['Y Basıklık (KURT)', 'KURT(B2:B21)', kurtY, 4],
    ['%95 Güven Yarı-Arası (CONFIDENCE.T)', '_xlfn.CONFIDENCE.T(0.05,I10,COUNT(B2:B21))', confT, 4],
    ['Tepe Yoğunluk NORM.DIST(μ,μ,s,0)', '_xlfn.NORM.DIST(I8,I8,I10,FALSE)', normPeakPdf, 4],
    ['Eğim t-İstatistiği (LET)', '_xlfn.LET(_xlpm.r,I4,_xlpm.df,COUNT(B2:B21)-2,ABS(_xlpm.r)*SQRT(_xlpm.df/(1-_xlpm.r*_xlpm.r)))', slopeTStat, 4],
    ['Student-t KDF T.DIST(2.1,18,1)', '_xlfn.T.DIST(2.1,COUNT(B2:B21)-2,TRUE)', tDistSample, 4],
    ['Eğim İki Kuyruklu p-Değeri (T.DIST.2T)', '_xlfn.T.DIST.2T(I16,COUNT(B2:B21)-2)', slopePVal, 4],
  ]
  sh2Stats.forEach(([label, formula, val, st], idx) => {
    const r = idx + 2
    sh2.setText(r, 7, label, 3)
    sh2.setFormula(r, 8, formula, val, st)
  })

  // Dynamic Arrays: SEQUENCE(10,1,1,1), FILTER(A2:B21, G2:G21), and SORT(L2:M13, 2, -1)
  sh2.setText(1, 10, 'SIRA (1..10)', 1)
  sh2.setFormula(2, 10, '_xlfn.SEQUENCE(10,1,1,1)', 1, 6, { arrayRef: 'K2:K11' })
  for (let k = 1; k < 10; k++) {
    sh2.setSpillShadowNumber(2 + k, 10, k + 1, 6)
  }

  const filteredPairs = xs.map((x, idx) => [x, ys[idx]]).filter((p) => p[1] >= 30)
  const sortedFiltered = [...filteredPairs].sort((a, b) => b[1] - a[1])
  const fEndRow = 1 + filteredPairs.length // row 13

  sh2.setText(1, 11, 'Filtre X (Y>=30)', 1)
  sh2.setText(1, 12, 'Filtre Y (Y>=30)', 1)
  sh2.setFormula(2, 11, '_xlfn._xlws.FILTER(A2:B21,G2:G21)', filteredPairs[0][0], 5, {
    arrayRef: `L2:M${fEndRow}`,
  })
  for (let r = 0; r < filteredPairs.length; r++) {
    if (r > 0) sh2.setSpillShadowNumber(2 + r, 11, filteredPairs[r][0], 5)
    sh2.setSpillShadowNumber(2 + r, 12, filteredPairs[r][1], 5)
  }

  sh2.setText(1, 14, 'Azalan Sıralı X', 1)
  sh2.setText(1, 15, 'Azalan Sıralı Y', 1)
  sh2.setFormula(2, 14, `_xlfn._xlws.SORT(L2:M${fEndRow},2,-1)`, sortedFiltered[0][0], 5, {
    arrayRef: `O2:P${fEndRow}`,
  })
  for (let r = 0; r < sortedFiltered.length; r++) {
    if (r > 0) sh2.setSpillShadowNumber(2 + r, 14, sortedFiltered[r][0], 5)
    sh2.setSpillShadowNumber(2 + r, 15, sortedFiltered[r][1], 5)
  }

  // Financial Cash-Flow Table: NPV, IRR, XNPV, XIRR in columns R:T (cols 17..19)
  sh2.setText(1, 17, 'Proje Dönemi', 1)
  sh2.setText(1, 18, 'Nakit Tarihi', 1)
  sh2.setText(1, 19, 'Nakit Akışı (TL)', 1)

  const cfSpec = [
    ['T0 Yatırım', [2026, 1, 15], -250000],
    ['Faz-1 Tahsilat', [2026, 6, 20], 45000],
    ['Faz-2 Tahsilat', [2026, 12, 15], 72000],
    ['Faz-3 Lisans', [2027, 7, 1], 88000],
    ['Faz-4 Bakım', [2028, 1, 15], 95000],
    ['Faz-5 Çıkış', [2028, 9, 30], 110000],
  ]
  const cfAmounts = cfSpec.map((c) => c[2])
  const cfSerials = cfSpec.map((c) => excelDateSerial(c[1][0], c[1][1], c[1][2]))

  cfSpec.forEach(([label, [y, m, d], amt], idx) => {
    const r = idx + 2
    sh2.setText(r, 17, label, 3)
    sh2.setFormula(r, 18, `DATE(${y},${m},${d})`, cfSerials[idx], 9)
    sh2.setNumber(r, 19, amt, 8)
  })

  const discRate = 0.18
  let npvPeriodic = cfAmounts[0]
  for (let i = 1; i < cfAmounts.length; i++) {
    npvPeriodic += cfAmounts[i] / (1 + discRate) ** i
  }
  const irrPeriodic = computeIrr(cfAmounts, 0.1)
  const xnpvVal = computeXnpv(discRate, cfAmounts, cfSerials)
  const xirrVal = computeXirr(cfAmounts, cfSerials, 0.1)
  const xirrCheck = computeXnpv(xirrVal, cfAmounts, cfSerials)

  sh2.setText(9, 17, 'İskonto Oranı (Yıllık)', 3)
  sh2.setNumber(9, 18, discRate, 7)

  const finMetrics = [
    ['Periyodik NBD (CF0 + NPV)', 'T2+NPV(S9,T3:T7)', npvPeriodic, 8],
    ['Periyodik İç Verim (IRR)', 'IRR(T2:T7)', irrPeriodic, 7],
    ['Gün-Bazlı NBD (XNPV)', 'XNPV(S9,T2:T7,S2:S7)', xnpvVal, 8],
    ['Gün-Bazlı İç Verim (XIRR)', 'XIRR(T2:T7,S2:S7)', xirrVal, 7],
    ['Kök Doğrulama XNPV(XIRR)', 'XNPV(S13,T2:T7,S2:S7)', xirrCheck, 4],
  ]
  finMetrics.forEach(([label, formula, val, st], idx) => {
    const r = 10 + idx
    sh2.setText(r, 17, label, 3)
    sh2.setFormula(r, 18, formula, val, st)
  })

  // =========================================================================
  // SHEET 3: Matris_ve_ODE
  // 3x3 Symmetric Positive-Definite Matrix A in A2:C4 + trace/Sarrus det/Frobenius/MINVERSE/MMULT,
  // 25-step Euler & RK2 ODE verification for dy/dt = -0.5*y, y(0)=10, and Cross-Sheet Summary
  // =========================================================================
  const sh3 = new SheetBuilder('Matris_ve_ODE', 'FF7C3AED', sst)
  const sh3Widths = [28, 18, 14, 4, 15, 15, 15, 4, 10, 11, 18, 18, 16, 18, 16]
  sh3Widths.forEach((w, idx) => sh3.setColWidth(idx + 1, w))

  // 3x3 SPD matrix A right in A2:C4 so =A2+B3+C4 is exact trace
  sh3.setText(1, 0, 'SPD_Matris_S1', 1)
  sh3.setText(1, 1, 'SPD_Matris_S2', 1)
  sh3.setText(1, 2, 'SPD_Matris_S3', 1)

  const matA = [
    [6, -2, 1],
    [-2, 5, -1],
    [1, -1, 4],
  ]
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      sh3.setNumber(r + 2, c, matA[r][c], 5)
    }
  }

  const traceA = matA[0][0] + matA[1][1] + matA[2][2] // 15
  const detA =
    matA[0][0] * matA[1][1] * matA[2][2] +
    matA[0][1] * matA[1][2] * matA[2][0] +
    matA[0][2] * matA[1][0] * matA[2][1] -
    matA[0][2] * matA[1][1] * matA[2][0] -
    matA[0][1] * matA[1][0] * matA[2][2] -
    matA[0][0] * matA[1][2] * matA[2][1] // 97
  let sumSqA = 0
  for (const row of matA) for (const v of row) sumSqA += v * v // 89
  const frobA = Math.sqrt(sumSqA)
  const minor2 = matA[0][0] * matA[1][1] - matA[0][1] * matA[1][0] // 26
  const invA = [
    [19 / 97, 7 / 97, -3 / 97],
    [7 / 97, 23 / 97, 4 / 97],
    [-3 / 97, 4 / 97, 26 / 97],
  ]
  const invA00 = invA[0][0]

  // Dynamic array MINVERSE(A2:C4) in E2:G4 and MMULT(A2:C4, E2:G4) in E7:G9
  sh3.setText(1, 4, 'Ters_A_S1', 1)
  sh3.setText(1, 5, 'Ters_A_S2', 1)
  sh3.setText(1, 6, 'Ters_A_S3', 1)
  sh3.setFormula(2, 4, 'MINVERSE(A2:C4)', invA00, 4, { arrayRef: 'E2:G4' })
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      if (r === 0 && c === 0) continue
      sh3.setSpillShadowNumber(2 + r, 4 + c, invA[r][c], 4)
    }
  }

  sh3.setText(6, 4, 'Birim_I_S1', 2)
  sh3.setText(6, 5, 'Birim_I_S2', 2)
  sh3.setText(6, 6, 'Birim_I_S3', 2)
  sh3.setFormula(7, 4, 'MMULT(A2:C4,E2:G4)', 1, 4, { arrayRef: 'E7:G9' })
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      if (r === 0 && c === 0) continue
      sh3.setSpillShadowNumber(7 + r, 4 + c, r === c ? 1 : 0, 4)
    }
  }

  // Linear Algebra verification block
  sh3.setText(5, 0, 'Doğrusal Cebir Değişmezi', 2)
  sh3.setText(5, 1, 'Formül Sonucu', 2)
  const laMetrics = [
    ['Matris İzi tr(A) = A2+B3+C4', 'A2+B3+C4', traceA, 10],
    ['Determinant (Sarrus Açılımı)', 'A2*B3*C4+B2*C3*A4+C2*A3*B4-C2*B3*A4-B2*A3*C4-A2*C3*B4', detA, 10],
    ['Determinant Doğrulama (MDETERM)', 'MDETERM(A2:C4)', detA, 4],
    ['Frobenius Normu ||A||_F', 'SQRT(SUMPRODUCT(A2:C4,A2:C4))', frobA, 10],
    ['Sylvester 2x2 Baş Minör Δ2 > 0', 'A2*B3-B2*A3', minor2, 4],
    ['Birim Matris İzi tr(A·A^-1) = 3', 'E7+F8+G9', 3, 4],
  ]
  laMetrics.forEach(([label, formula, val, st], idx) => {
    const r = 6 + idx
    sh3.setText(r, 0, label, 3)
    sh3.setFormula(r, 1, formula, val, st)
  })

  // ODE Parameters in A13:B16
  const y0 = 10
  const lambda = -0.5
  const hStep = 0.1
  sh3.setText(13, 0, 'ODE Başlangıç Koşulu y(0)', 3)
  sh3.setNumber(13, 1, y0, 5)
  sh3.setText(14, 0, 'Sönüm Katsayısı λ (dy/dt = λy)', 3)
  sh3.setNumber(14, 1, lambda, 5)
  sh3.setText(15, 0, 'İntegrasyon Adımı h', 3)
  sh3.setNumber(15, 1, hStep, 5)

  // 25-step Numerical ODE Table in I1:O27 (initial n=0 at row 2 + 25 steps n=1..25 at rows 3..27)
  const odeHeaders = [
    'Adım n',
    't_n',
    'Analitik 10*e^(-0.5t)',
    'Açık Euler y_n',
    '|Hata| Euler',
    'RK2 (Heun) y_n',
    '|Hata| RK2',
  ]
  odeHeaders.forEach((h, idx) => sh3.setText(1, 8 + idx, h, 1))

  let yEuler = y0
  let yRk2 = y0
  const eulerErrs = []
  const rk2Errs = []

  for (let n = 0; n <= 25; n++) {
    const r = n + 2
    const t = n * hStep
    const yExact = 10 * Math.exp(-0.5 * t)
    if (n > 0) {
      yEuler = yEuler + hStep * (lambda * yEuler)
      const k1 = lambda * yRk2
      const k2 = lambda * (yRk2 + hStep * k1)
      yRk2 = yRk2 + 0.5 * hStep * (k1 + k2)
    }
    const errE = Math.abs(yEuler - yExact)
    const errR = Math.abs(yRk2 - yExact)
    eulerErrs.push(errE)
    rk2Errs.push(errR)

    if (n === 0) {
      sh3.setNumber(r, 8, 0, 6)
      sh3.setFormula(r, 9, `I2*$B$15`, 0, 5)
      sh3.setFormula(r, 10, `10*EXP(-0.5*J2)`, yExact, 4)
      sh3.setFormula(r, 11, `$B$13`, yEuler, 4)
      sh3.setFormula(r, 12, `ABS(L2-K2)`, errE, 4)
      sh3.setFormula(r, 13, `$B$13`, yRk2, 4)
      sh3.setFormula(r, 14, `ABS(N2-K2)`, errR, 4)
    } else {
      sh3.setFormula(r, 8, `I${r - 1}+1`, n, 6)
      sh3.setFormula(r, 9, `I${r}*$B$15`, t, 5)
      sh3.setFormula(r, 10, `10*EXP(-0.5*J${r})`, yExact, 4)
      sh3.setFormula(r, 11, `L${r - 1}+$B$15*($B$14*L${r - 1})`, yEuler, 4)
      sh3.setFormula(r, 12, `ABS(L${r}-K${r})`, errE, 4)
      sh3.setFormula(
        r,
        13,
        `_xlfn.LET(_xlpm.kbir,$B$14*N${r - 1},_xlpm.kiki,$B$14*(N${r - 1}+$B$15*_xlpm.kbir),N${r - 1}+0.5*$B$15*(_xlpm.kbir+_xlpm.kiki))`,
        yRk2,
        4,
      )
      sh3.setFormula(r, 14, `ABS(N${r}-K${r})`, errR, 4)
    }
  }

  const maxEulerErr = Math.max(...eulerErrs)
  const maxRk2Err = Math.max(...rk2Errs)
  const rk2Gain = maxEulerErr / maxRk2Err

  // Cross-Sheet Executive Summary in A17:B27
  sh3.setText(17, 0, 'Sayfalar Arası Sayısal Doğrulama Özeti', 2)
  sh3.setText(17, 1, 'Değer', 2)
  const crossSummary = [
    ['Sinyal Merkezi Fark Maks Türev Hatası', 'Sinyal_Analiz!M8', maxCentralFdErr, 10],
    ['Sinyal Yamuk İntegral [0,1] Hatası', 'Sinyal_Analiz!M6', totalIntErr, 4],
    ['Sinyal Kümülatif İntegral Maks Hatası', 'Sinyal_Analiz!M7', maxCumIntErr, 4],
    ['Sinyal RMS Genliği', 'Sinyal_Analiz!M11', rmsSignal, 4],
    ['İstatistik Doğrusal Regresyon R²', 'Istatistik_Finans!I5', rsq, 10],
    ['İstatistik Regresyon Eğimi', 'Istatistik_Finans!I2', slope, 4],
    ['Finans Gün-Bazlı İç Verim (XIRR)', 'Istatistik_Finans!S13', xirrVal, 7],
    ['ODE 25-Adım Açık Euler Maks Global Hata', 'MAX(M2:M27)', maxEulerErr, 10],
    ['ODE 25-Adım RK2 (Heun) Maks Global Hata', 'MAX(O2:O27)', maxRk2Err, 10],
    ['ODE RK2 / Euler Hata İyileşme Oranı', 'B25/B26', rk2Gain, 5],
  ]
  crossSummary.forEach(([label, formula, val, st], idx) => {
    const r = 18 + idx
    sh3.setText(r, 0, label, 3)
    sh3.setFormula(r, 1, formula, val, st)
  })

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
    '<sheet name="Sinyal_Analiz" sheetId="1" r:id="rId1"/>' +
    '<sheet name="Istatistik_Finans" sheetId="2" r:id="rId2"/>' +
    '<sheet name="Matris_ve_ODE" sheetId="3" r:id="rId3"/>' +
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

  const s1Xml = sh1.toXml(includeCachedValues)
  const s2Xml = sh2.toXml(includeCachedValues)
  const s3Xml = sh3.toXml(includeCachedValues)

  const zipBuf = buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: buildStylesXml() },
    { name: 'xl/sharedStrings.xml', data: sst.toXml() },
    { name: 'xl/metadata.xml', data: metadataXml },
    { name: 'xl/worksheets/sheet1.xml', data: s1Xml },
    { name: 'xl/worksheets/sheet2.xml', data: s2Xml },
    { name: 'xl/worksheets/sheet3.xml', data: s3Xml },
  ])

  return {
    zipBuf,
    expected: {
      dt,
      trapTotal,
      exactTotal,
      totalIntErr,
      maxCumIntErr,
      maxCentralFdErr,
      maxAllFdErr,
      maeCentralFd,
      rmsSignal,
      peakAbsSignal,
      slope,
      intercept,
      correl,
      rsq,
      steyx,
      meanY,
      medianY,
      sdY,
      zScore0: zScores[0],
      zScore19: zScores[19],
      slopeTStat,
      slopePVal,
      tDistSample,
      filteredCount: filteredPairs.length,
      sortedTopY: sortedFiltered[0][1],
      npvPeriodic,
      irrPeriodic,
      xnpvVal,
      xirrVal,
      xirrCheck,
      traceA,
      detA,
      frobA,
      invA00,
      maxEulerErr,
      maxRk2Err,
      rk2Gain,
    },
  }
}

// ---------------------------------------------------------------------------
// 5. Wasm Verification Harness (Import + Full Recalculation + Multi-Sheet Audit)
// ---------------------------------------------------------------------------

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

function assertClose(actual, expected, tol, label) {
  assert.equal(typeof actual, 'number', `${label}: expected numeric value, got ${JSON.stringify(actual)}`)
  assert(Number.isFinite(actual), `${label}: value is not finite (${actual})`)
  const diff = Math.abs(actual - expected)
  assert(
    diff <= tol,
    `${label}: actual=${actual} vs expected=${expected} (|diff|=${diff} > tol=${tol})`,
  )
}

// Write examples/matematikci_sayisal_analiz.xlsx
const t0 = Date.now()
const { zipBuf: fullXlsx, expected } = generateMathWorkbook(true)
const { zipBuf: uncachedXlsx } = generateMathWorkbook(false)

mkdirSync(dirname(outXlsxPath), { recursive: true })
writeFileSync(outXlsxPath, fullXlsx)

// Instantiate dist/surface.wasm (zero-import sandbox)
const wasmBytes = readFileSync(wasmPath)
const wasmModule = new WebAssembly.Module(wasmBytes)
assert.equal(WebAssembly.Module.imports(wasmModule).length, 0, 'surface.wasm must have 0 imports')
const instance = new WebAssembly.Instance(wasmModule, {})
const e = instance.exports
if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors()

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')
const HEADER_WORDS = 32
const HEADER_BYTES = HEADER_WORDS * 4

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
    if (raw.length > 0) new Uint8Array(e.memory.buffer, ptr, raw.length).set(raw)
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

const handle = e.open_surface(1280, 800, 1)
assert(handle !== 0n, 'open_surface failed')
const hdrPtr = alloc(HEADER_BYTES)

try {
  // Pass A: Import uncached copy first so Wasm MUST compute every single <v> purely from formulas
  const uncachedRows = withBytes(uncachedXlsx, (ptr, len) => e.sheet_import_xlsx(handle, ptr, len) >>> 0)
  assert.equal(uncachedRows, 65, `Uncached XLSX import expected max_row=65, got ${uncachedRows}`)
  const uncachedFlags = e.sheet_import_report_flags(handle) >>> 0
  const uncachedReport = copyOutText(e.sheet_import_report_len, e.sheet_import_report_copy, handle)
  assert.equal(uncachedFlags, 0, `Uncached XLSX import had unexpected flags=${uncachedFlags}: ${uncachedReport}`)

  const okStep1 = e.step_surface(handle, 2_000_000n, 0, 0, 0, 0, hdrPtr, HEADER_WORDS) >>> 0
  assert(okStep1 > 0, 'step_surface after uncached import failed')

  const exportedFromUncached = copyOutBytes(e.sheet_export_xlsx_len, e.sheet_export_xlsx_copy, handle)
  const zipParts = readZip(Buffer.from(exportedFromUncached))
  const ssList = parseSharedStringsXml(zipParts.get('xl/sharedStrings.xml').toString('utf8'))

  const s1 = parseExportedWorksheetCells(zipParts.get('xl/worksheets/sheet1.xml').toString('utf8'), ssList)
  const s2 = parseExportedWorksheetCells(zipParts.get('xl/worksheets/sheet2.xml').toString('utf8'), ssList)
  const s3 = parseExportedWorksheetCells(zipParts.get('xl/worksheets/sheet3.xml').toString('utf8'), ssList)

  assert.deepEqual(s1.errors, [], `Sheet 1 (Sinyal_Analiz) formula errors: ${JSON.stringify(s1.errors)}`)
  assert.deepEqual(s2.errors, [], `Sheet 2 (Istatistik_Finans) formula errors: ${JSON.stringify(s2.errors)}`)
  assert.deepEqual(s3.errors, [], `Sheet 3 (Matris_ve_ODE) formula errors: ${JSON.stringify(s3.errors)}`)

  // Pass B: Import the saved disk file examples/matematikci_sayisal_analiz.xlsx (with cached <v>)
  // and verify BloodSheet's post-recalc honesty audit reports 0 value mismatches and 0 loss flags!
  const diskBytes = readFileSync(outXlsxPath)
  const diskRows = withBytes(diskBytes, (ptr, len) => e.sheet_import_xlsx(handle, ptr, len) >>> 0)
  assert.equal(diskRows, 65, `Disk XLSX import expected max_row=65, got ${diskRows}`)
  const diskFlags = e.sheet_import_report_flags(handle) >>> 0
  const diskReport = copyOutText(e.sheet_import_report_len, e.sheet_import_report_copy, handle)
  assert.equal(diskFlags, 0, `Disk XLSX honesty audit reported flags=${diskFlags}: ${diskReport}`)

  // Verify conditional formatting <dxfs> round-tripped in styles.xml & sheet1.xml
  const stylesOut = zipParts.get('xl/styles.xml').toString('utf8')
  const sheet1Out = zipParts.get('xl/worksheets/sheet1.xml').toString('utf8')
  assert(stylesOut.includes('<dxfs count="3">'), 'Expected 3 <dxf> entries preserved on XLSX export')
  assert(sheet1Out.includes('<conditionalFormatting sqref="B2:B65">'), 'Expected conditionalFormatting preserved on Sheet 1')

  // Verify exact numerical results computed by BloodSheet Wasm across all 3 sheets
  const w1 = s1.cells
  const w2 = s2.cells
  const w3 = s3.cells

  // Note: BloodSheet's OOXML/CSV serializer uses core.format_number() which rounds values in [1e-9, 1e15)
  // to 9 decimal places (max serialization rounding 5e-10), while preserving < 1e-9 in full scientific notation.
  const SER_TOL = 1e-9
  assertClose(w1.get('M2').value, 64, SER_TOL, 'Sinyal N')
  assertClose(w1.get('M3').value, expected.dt, SER_TOL, 'Sinyal dt')
  assertClose(w1.get('M4').value, expected.trapTotal, SER_TOL, 'Trapezoidal integral [0,1]')
  assertClose(w1.get('M5').value, 0.2, SER_TOL, 'Exact analytical integral [0,1]')
  assertClose(w1.get('M6').value, expected.totalIntErr, 1e-12, 'Full-period integral error (< 1e-9 scientific)')
  assertClose(w1.get('M7').value, expected.maxCumIntErr, SER_TOL, 'Cumulative integral max error')
  assertClose(w1.get('M8').value, expected.maxCentralFdErr, SER_TOL, 'Central FD max error')
  assertClose(w1.get('M9').value, expected.maxAllFdErr, SER_TOL, 'Full-grid FD max error')
  assertClose(w1.get('M11').value, expected.rmsSignal, SER_TOL, 'Signal RMS (SQRT/AVERAGE)')
  assertClose(w1.get('M12').value, expected.rmsSignal, SER_TOL, 'Signal RMS (SUMPRODUCT)')

  assertClose(w2.get('I2').value, expected.slope, SER_TOL, 'Regression SLOPE')
  assertClose(w2.get('I3').value, expected.intercept, SER_TOL, 'Regression INTERCEPT')
  assertClose(w2.get('I4').value, expected.correl, SER_TOL, 'Regression CORREL')
  assertClose(w2.get('I5').value, expected.rsq, SER_TOL, 'Regression RSQ')
  assertClose(w2.get('I6').value, expected.rsq, SER_TOL, 'Regression CORREL^2')
  assertClose(w2.get('C2').value, expected.zScore0, SER_TOL, 'LET Z-score row 2')
  assertClose(w2.get('C21').value, expected.zScore19, SER_TOL, 'LET Z-score row 21')
  assertClose(w2.get('I17').value, expected.tDistSample, SER_TOL, 'T.DIST(2.1, 18, TRUE)')
  assertClose(w2.get('I18').value, expected.slopePVal, 1e-15, 'T.DIST.2T slope p-value (< 1e-9 scientific)')
  // Dynamic array spill shadow cells verification
  assertClose(w2.get('K2').value, 1, SER_TOL, 'SEQUENCE K2')
  assertClose(w2.get('K11').value, 10, SER_TOL, 'SEQUENCE spill K11')
  assertClose(w2.get('L2').value, 7.0, SER_TOL, 'FILTER spill anchor L2')
  assertClose(w2.get('M2').value, 30.8, SER_TOL, 'FILTER spill col 2 M2')
  assertClose(w2.get('O2').value, 14.8, SER_TOL, 'SORT(L2:M13,2,-1) top X O2')
  assertClose(w2.get('P2').value, 48.3, SER_TOL, 'SORT(L2:M13,2,-1) top Y P2')
  assertClose(w2.get('S10').value, expected.npvPeriodic, 1e-7, 'Periodic NPV')
  assertClose(w2.get('S11').value, expected.irrPeriodic, 1e-7, 'Periodic IRR')
  assertClose(w2.get('S12').value, expected.xnpvVal, 1e-6, 'Irregular XNPV')
  assertClose(w2.get('S13').value, expected.xirrVal, 1e-7, 'Irregular XIRR')
  assert(Math.abs(w2.get('S14').value) < 1e-3, `Expected XNPV(XIRR) ~ 0, got ${w2.get('S14').value}`)

  assertClose(w3.get('B6').value, 15, SER_TOL, 'SPD Matrix Trace')
  assertClose(w3.get('B7').value, 97, SER_TOL, 'SPD Matrix Determinant (Sarrus)')
  assertClose(w3.get('B8').value, 97, SER_TOL, 'SPD Matrix Determinant (MDETERM)')
  assertClose(w3.get('B9').value, expected.frobA, SER_TOL, 'SPD Matrix Frobenius Norm')
  assertClose(w3.get('E2').value, 19 / 97, SER_TOL, 'MINVERSE(A2:C4)[0,0]')
  assertClose(w3.get('B11').value, 3, SER_TOL, 'tr(A * A^-1) = 3 via MMULT(A2:C4, E2:G4)')
  assertClose(w3.get('B25').value, expected.maxEulerErr, SER_TOL, 'ODE Euler 25-step max error')
  assertClose(w3.get('B26').value, expected.maxRk2Err, SER_TOL, 'ODE RK2 25-step max error')
  // Cross-sheet links on Sheet 3
  assertClose(w3.get('B18').value, w1.get('M8').value, SER_TOL, 'Cross-sheet Sinyal max FD error')
  assertClose(w3.get('B22').value, w2.get('I5').value, SER_TOL, 'Cross-sheet Istatistik R^2')
  assertClose(w3.get('B24').value, w2.get('S13').value, SER_TOL, 'Cross-sheet Finans XIRR')

  // Pass C: Isolated diagnostic probe documenting real missing functions / edge behaviors in BloodSheet Wasm
  const probeFormulas = [
    ['SIN(1)', '=SIN(1)'],
    ['COS(0)', '=COS(0)'],
    ['SUMSQ(3,4)', '=SUMSQ(3,4)'],
    ['NORM.S.DIST(0,TRUE)', '=NORM.S.DIST(0,TRUE)'],
    ['T.DIST.RT(2,10)', '=T.DIST.RT(2,10)'],
    ['NORM.DIST(-9,0,1,TRUE)', '=NORM.DIST(-9,0,1,TRUE)'],
  ]
  const probeCsv = probeFormulas.map(([, f]) => `"${f.replaceAll('"', '""')}"`).join(',') + '\n'
  const pRows = withBytes(probeCsv, (ptr, len) => e.sheet_import_csv(handle, ptr, len) >>> 0)
  assert.equal(pRows, 1)
  const probeOut = copyOutText(e.sheet_export_csv_safe_len, e.sheet_export_csv_copy, handle).trim().split(',')

  const totalFormulas = s1.formulaCount + s2.formulaCount + s3.formulaCount
  const elapsedMs = Date.now() - t0

  console.log('======================================================================')
  console.log('BLOODSHEET APPLIED MATHEMATICS & NUMERICAL ANALYSIS STRESS TEST PASSED')
  console.log('======================================================================')
  console.log(`Workbook   : ${outXlsxPath} (${diskBytes.length} bytes, 3 sheets)`)
  console.log(`Formulas   : ${totalFormulas} total (${s1.formulaCount} Sinyal + ${s2.formulaCount} Istatistik + ${s3.formulaCount} Matris/ODE)`)
  console.log(`Errors     : 0 (#REF!/#NAME?/#VALUE!/#PARSE!/#CYCLE!/#NUM!/#SPILL! = 0)`)
  console.log(`AuditFlags : 0x${diskFlags.toString(16)} (0 loss, 0 unparsed, 0 cached-value mismatch)`)
  console.log(`Elapsed    : ${elapsedMs} ms`)
  console.log('----------------------------------------------------------------------')
  console.log('[1] Sinyal_Analiz (64-sample composite harmonic on [0, 1], dt = 1/63)')
  console.log(`    Trapezoidal Integral [0,1] : ${w1.get('M4').value} (Exact: ${w1.get('M5').value}, |err|=${w1.get('M6').value})`)
  console.log(`    Cumulative Int. Max Error  : ${w1.get('M7').value}`)
  console.log(`    Central FD Max Error (int) : ${w1.get('M8').value} (Full-grid w/ 3-pt bdry: ${w1.get('M9').value})`)
  console.log(`    Central FD MAE (interior)  : ${w1.get('M10').value}`)
  console.log(`    Signal RMS Amplitude       : ${w1.get('M11').value} (Peak |f|: ${w1.get('M13').value})`)
  console.log('[2] Istatistik_Finans (n=20 regression, LET z-scores, spills, XIRR)')
  console.log(`    SLOPE / INTERCEPT          : ${w2.get('I2').value} / ${w2.get('I3').value}`)
  console.log(`    CORREL / R^2 (RSQ)         : ${w2.get('I4').value} / ${w2.get('I5').value}`)
  console.log(`    STEYX / STDEV.S(Y)         : ${w2.get('I7').value} / ${w2.get('I10').value}`)
  console.log(`    LET Z-Score (C2, C21)      : z_1=${w2.get('C2').value}, z_20=${w2.get('C21').value}`)
  console.log(`    T.DIST(2.1,18,1) / p-val   : ${w2.get('I17').value} / ${w2.get('I18').value}`)
  console.log(`    FILTER -> SORT(L2:M13,2,-1): ${expected.filteredCount} rows spilled, top=(${w2.get('O2').value}, ${w2.get('P2').value})`)
  console.log(`    Periodic NPV / IRR         : ${w2.get('S10').value} TL / ${(w2.get('S11').value * 100).toFixed(4)}%`)
  console.log(`    Exact-Date XNPV / XIRR     : ${w2.get('S12').value} TL / ${(w2.get('S13').value * 100).toFixed(4)}% (residual=${w2.get('S14').value})`)
  console.log('[3] Matris_ve_ODE (3x3 SPD Matrix + 25-step Euler & RK2 ODE)')
  console.log(`    Trace / Det (Sarrus & LU)  : ${w3.get('B6').value} / ${w3.get('B7').value} (MDETERM=${w3.get('B8').value})`)
  console.log(`    Frobenius Norm ||A||_F     : ${w3.get('B9').value} (sqrt(89))`)
  console.log(`    tr(A * MINVERSE(A))        : ${w3.get('B11').value}`)
  console.log(`    ODE y(2.5) Exact           : ${w3.get('K27').value}`)
  console.log(`    ODE 25-step Max Error      : Euler=${w3.get('B25').value}, RK2=${w3.get('B26').value} (${w3.get('B27').value.toFixed(2)}x gain)`)
  console.log('----------------------------------------------------------------------')
  console.log('[Diagnostic Probe of Engine Gaps]')
  probeFormulas.forEach(([label], idx) => {
    console.log(`    ${label.padEnd(24)} -> ${probeOut[idx]}`)
  })
} finally {
  e.blood_free(hdrPtr, HEADER_BYTES)
  e.close_surface(handle)
}
