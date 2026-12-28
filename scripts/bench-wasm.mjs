import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'

const wasmPath = resolve('dist/surface.wasm')
const wasmBytes = readFileSync(wasmPath)
const { module, instance } = await WebAssembly.instantiate(wasmBytes, {})
assert.equal(WebAssembly.Module.imports(module).length, 0, 'Wasm module must have zero imports')
const e = instance.exports
const encoder = new TextEncoder()

function alloc(n) {
  const ptr = e.blood_alloc(Math.max(1, n), 16) >>> 0
  assert(ptr > 0, `blood_alloc(${n}) failed`)
  return ptr
}

if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors()

function openSurface() {
  const handle = e.open_surface(1280, 800, 1)
  assert(handle !== 0n, 'open_surface failed')
  return handle
}

function withU8(u8, fn) {
  const ptr = alloc(u8.length)
  try {
    new Uint8Array(e.memory.buffer, ptr, u8.length).set(u8)
    return fn(ptr, u8.length)
  } finally {
    e.blood_free(ptr, u8.length)
  }
}

function makeCsv(rows) {
  const cats = ['A', 'B', 'C', 'D']
  const lines = new Array(rows + 1)
  lines[0] = 'Kategori,Deger,Kod'
  for (let i = 1; i <= rows; i++) {
    lines[i] = `${cats[i & 3]},${i},K${i}`
  }
  return encoder.encode(lines.join('\n'))
}

function fmt(ms) {
  return `${ms.toFixed(1)} ms`
}

const results = {}

// 1. CSV import scaling (1k / 10k / 50k / 100k rows)
for (const rows of [1_000, 10_000, 50_000, 100_000]) {
  const csv = makeCsv(rows)
  const h = openSurface()
  const t0 = performance.now()
  const imported = withU8(csv, (ptr, len) => e.sheet_import_csv(h, ptr, len) >>> 0)
  const dt = performance.now() - t0
  assert(imported >= rows, `import ${rows} failed: ${imported}`)
  results[`csv_import_${rows}`] = { rows: imported, bytes: csv.length, ms: Number(dt.toFixed(1)) }
  e.close_surface(h)
}

// 2. 50k-row sheet: single-cell edit recalc latency + sparse SUM / SUMIF
{
  const rows = 50_000
  const csv = makeCsv(rows)
  const h = openSurface()
  const imported = withU8(csv, (ptr, len) => e.sheet_import_csv(h, ptr, len) >>> 0)
  assert(imported >= rows)

  // Measure 20 single-cell edits via sheet_paste_tsv at A1
  const editTimes = []
  for (let i = 0; i < 20; i++) {
    const payload = encoder.encode(`Edit_${i}`)
    const t0 = performance.now()
    withU8(payload, (ptr, len) => e.sheet_paste_tsv(h, ptr, len) >>> 0)
    editTimes.push(performance.now() - t0)
  }
  const avgEdit = editTimes.reduce((a, b) => a + b, 0) / editTimes.length
  const maxEdit = Math.max(...editTimes)
  results.edit_50k_single_cell = { avgMs: Number(avgEdit.toFixed(2)), maxMs: Number(maxEdit.toFixed(2)) }

  // Measure sparse SUM(B2:B50001) and SUMIF(A2:A50001,"A",B2:B50001)
  const sumFormula = encoder.encode('=SUM(B2:B50001)\t=SUMIF(A2:A50001,"A",B2:B50001)')
  const tSum0 = performance.now()
  withU8(sumFormula, (ptr, len) => e.sheet_paste_tsv(h, ptr, len) >>> 0)
  const tSumMs = performance.now() - tSum0

  // Verify values via exported CSV first line
  const csvLen = e.sheet_export_print_csv_len(h) >>> 0
  const outPtr = alloc(csvLen)
  let firstLine = ''
  try {
    const got = e.sheet_export_csv_copy(h, outPtr, csvLen) >>> 0
    const text = new TextDecoder().decode(new Uint8Array(e.memory.buffer, outPtr, Math.min(got, 256)))
    firstLine = text.split(/\r?\n/)[0] || ''
  } finally {
    e.blood_free(outPtr, csvLen)
  }
  assert(!firstLine.includes('#REF!'), `50k SUM/SUMIF hit #REF!: ${firstLine}`)
  // Sum of 1..50000 = 1250025000
  assert(firstLine.includes('1250025000'), `Expected exact 50k SUM 1250025000 in "${firstLine}"`)
  results.sparse_sum_sumif_50k = { ms: Number(tSumMs.toFixed(1)), preview: firstLine }
  e.close_surface(h)
}

// 3. XLSX export scaling (1k / 10k rows)
for (const rows of [1_000, 10_000]) {
  const csv = makeCsv(rows)
  const h = openSurface()
  withU8(csv, (ptr, len) => e.sheet_import_csv(h, ptr, len) >>> 0)
  const t0 = performance.now()
  const xLen = e.sheet_export_xlsx_len(h) >>> 0
  const dt = performance.now() - t0
  assert(xLen > 1000, `xlsx export ${rows} failed`)
  results[`xlsx_export_${rows}`] = { bytes: xLen, ms: Number(dt.toFixed(1)) }
  e.close_surface(h)
}

// 4. WebCrypto 600,000-iteration PBKDF2-HMAC-SHA256 + Wasm ChaCha20-Poly1305 .bsheet seal/open
if (typeof e.sheet_export_bsheet_with_key_len === 'function' && globalThis.crypto?.subtle) {
  const h = openSurface()
  const csv = makeCsv(1_000)
  withU8(csv, (ptr, len) => e.sheet_import_csv(h, ptr, len) >>> 0)

  const pwd = encoder.encode('BenchPass#2026!')
  const saltNonce = new Uint8Array(28)
  globalThis.crypto.getRandomValues(saltNonce)
  const salt = saltNonce.subarray(0, 16)
  const iters = 600_000

  const tKdf0 = performance.now()
  const baseKey = await globalThis.crypto.subtle.importKey('raw', pwd, 'PBKDF2', false, ['deriveBits'])
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iters },
    baseKey,
    256,
  )
  const key = new Uint8Array(bits)
  const kdfMs = performance.now() - tKdf0

  const tSeal0 = performance.now()
  const kPtr = alloc(32)
  const snPtr = alloc(28)
  let bsLen = 0
  try {
    new Uint8Array(e.memory.buffer, kPtr, 32).set(key)
    new Uint8Array(e.memory.buffer, snPtr, 28).set(saltNonce)
    bsLen = e.sheet_export_bsheet_with_key_len(h, kPtr, 32, snPtr, 28, iters) >>> 0
  } finally {
    new Uint8Array(e.memory.buffer, kPtr, 32).fill(0)
    e.blood_free(snPtr, 28)
    e.blood_free(kPtr, 32)
  }
  assert(bsLen > 500, `bsheet seal failed: ${bsLen}`)
  const outPtr = alloc(bsLen)
  let bsBytes
  try {
    const got = e.sheet_export_bsheet_copy(h, outPtr, bsLen) >>> 0
    bsBytes = new Uint8Array(e.memory.buffer, outPtr, got).slice()
  } finally {
    e.blood_free(outPtr, bsLen)
  }
  const sealMs = performance.now() - tSeal0

  const tOpen0 = performance.now()
  const dPtr = alloc(bsBytes.length)
  const okPtr = alloc(32)
  let openedRows = 0
  try {
    new Uint8Array(e.memory.buffer, dPtr, bsBytes.length).set(bsBytes)
    new Uint8Array(e.memory.buffer, okPtr, 32).set(key)
    openedRows = e.sheet_import_bsheet_with_key(h, dPtr, bsBytes.length, okPtr, 32) >>> 0
  } finally {
    new Uint8Array(e.memory.buffer, okPtr, 32).fill(0)
    e.blood_free(okPtr, 32)
    e.blood_free(dPtr, bsBytes.length)
  }
  const openMs = performance.now() - tOpen0
  key.fill(0)
  assert(openedRows >= 1000 && openedRows < 0xfffffff0, `bsheet open failed: ${openedRows}`)
  results.bsheet_webcrypto_600k = {
    iters,
    bytes: bsBytes.length,
    kdfMs: Number(kdfMs.toFixed(1)),
    wasmSealMs: Number(sealMs.toFixed(1)),
    wasmOpenMs: Number(openMs.toFixed(1)),
  }
  e.close_surface(h)
}

console.log('BLOODSHEET_BENCHMARK_RESULTS:')
console.log(JSON.stringify(results, null, 2))
console.log(`Summary: 50k import=${fmt(results.csv_import_50000.ms)}, 100k import=${fmt(results.csv_import_100000.ms)}, 50k edit=${results.edit_50k_single_cell.avgMs} ms avg, 50k SUM+SUMIF=${fmt(results.sparse_sum_sumif_50k.ms)}`)
