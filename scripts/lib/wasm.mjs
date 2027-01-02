// Shared zero-import WebAssembly loader and memory bridge for BloodSheet Node scripts.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..')
export const DEFAULT_WASM_PATH = path.join(ROOT_DIR, 'dist', 'surface.wasm')

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

/**
 * Instantiates `dist/surface.wasm` with empty imports (asserting zero Wasm imports)
 * and returns a clean helper bundle for memory allocation and text/binary bridging.
 */
export async function loadBloodSheetWasm(wasmPath = DEFAULT_WASM_PATH) {
  const bytes = readFileSync(wasmPath)
  const { module, instance } = await WebAssembly.instantiate(bytes, {})
  const imports = WebAssembly.Module.imports(module)
  assert.equal(imports.length, 0, 'Wasm module must have zero imports')
  const e = instance.exports
  if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors()

  function alloc(n) {
    const size = Math.max(1, n)
    const ptr = e.blood_alloc(size, 16) >>> 0
    assert(ptr > 0, `blood_alloc(${size}) failed`)
    return ptr
  }

  function withBytes(strOrBytes, fn) {
    const raw = (strOrBytes instanceof Uint8Array) ? strOrBytes : encoder.encode(String(strOrBytes))
    const allocLen = Math.max(1, raw.length)
    const ptr = alloc(allocLen)
    try {
      if (raw.length > 0) new Uint8Array(e.memory.buffer, ptr, raw.length).set(raw)
      return fn(ptr, raw.length)
    } finally {
      e.blood_free(ptr, allocLen)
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

  function copyOutText(lenFn, copyFn, handle) {
    const out = copyOutBytes(lenFn, copyFn, handle)
    return out.length ? decoder.decode(out) : ''
  }

  function openSurface(w = 1280, h = 800, scale = 1) {
    const handle = e.open_surface(w, h, scale)
    assert(handle !== 0n, 'open_surface failed')
    return handle
  }

  return {
    module,
    instance,
    exports: e,
    wasmBytes: bytes,
    encoder,
    decoder,
    alloc,
    withBytes,
    copyOutBytes,
    copyOutText,
    openSurface,
  }
}
