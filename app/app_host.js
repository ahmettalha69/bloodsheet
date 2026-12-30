import {
  EV, A11Y_ACT, ROLE, A11Y_FLAG, CTRL_OVERLAY, EDIT_OP, STRIDE,
  ABI_VERSION, HEADER_WORDS, HEADER_BYTES, MAX_EDIT_BYTES,
  FLAG_RING, FLAG_QUIT, FLAG_HAS_FOCUS_VALUE, FLAG_MODAL,
  SURFACE_VISIBLE, SURFACE_OVERLAY,
  HEADER, A11Y, SURFACE, decodeWakeup,
} from './abi.js'
import { bindEditor } from './editor.js'
import { load, renderer, readRuns } from './render.js'
import { formatTrap } from './trap.js'

export const MAX_TIMEOUT_MS = 2_147_483_647

export function clampTimeoutMs(delayMs) {
  if (typeof delayMs !== 'number' || Number.isNaN(delayMs) || delayMs <= 0) return 0
  if (!Number.isFinite(delayMs) || delayMs >= MAX_TIMEOUT_MS) return MAX_TIMEOUT_MS
  return Math.ceil(delayMs)
}

const BSHEET_DEFAULT_ITERS = 600_000
const BSHEET_MIN_ITERS = 10_000
const BSHEET_MAX_ITERS = 1_000_000

const MAX_I32 = 0x7fffffff
const MAX_U64 = 0xffffffffffffffffn
const MAX_U64_MS = Number(MAX_U64) / 1e6
const EMPTY_U8 = new Uint8Array(0)
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })

const KEY_CODES = Object.freeze({
  Tab: 9,
  Enter: 13,
  Escape: 27,
  ' ': 32,
  Backspace: 127,
  ArrowUp: 63232,
  ArrowDown: 63233,
  ArrowLeft: 63234,
  ArrowRight: 63235,
  F1: 63236,
  F2: 63237,
  F3: 63238,
  F4: 63239,
  F5: 63240,
  F6: 63241,
  F7: 63242,
  F8: 63243,
  F9: 63244,
  F10: 63245,
  F11: 63246,
  F12: 63247,
  Insert: 63271,
  Delete: 63272,
  Home: 63273,
  End: 63275,
  PageUp: 63276,
  PageDown: 63277,
})

function applyOverlayBoxStyle(el) {
  el.style.position = 'absolute'
  el.style.inset = '0'
  el.style.width = '100%'
  el.style.height = '100%'
  el.style.pointerEvents = 'none'
}

// Mounts `#overlay`, `#overlay-labels`, and `#access-overlay` directly after `#access` so
// opaque overlays paint above base HTML inputs while overlay-owned controls stay visible
// above `#overlay-labels` and `pointer-events: none` keeps uncovered controls interactive.
export function ensureOverlayCanvases(surface, access) {
  const createdIds = []
  const placeAfter = (id, tag, ariaHidden, after) => {
    let c = document.getElementById(id)
    if (!c) {
      c = document.createElement(tag)
      c.id = id
      createdIds.push(id)
    }
    if (ariaHidden) c.setAttribute('aria-hidden', 'true')
    applyOverlayBoxStyle(c)
    const next = after?.parentNode === surface ? after.nextSibling : null
    if (next !== c) {
      if (next) surface.insertBefore(c, next)
      else if (c.parentNode !== surface || c.nextSibling !== null) surface.appendChild(c)
    }
    return c
  }
  const overlayBack = placeAfter('overlay', 'canvas', true, access)
  const overlayLabels = placeAfter('overlay-labels', 'canvas', true, overlayBack)
  const accessOverlay = placeAfter('access-overlay', 'div', false, overlayLabels)
  return { overlayBack, overlayLabels, accessOverlay, createdIds }
}

// Converts milliseconds to a non-negative u64 nanosecond timestamp.
// Non-finite (`NaN`, `±Infinity`) and non-positive values clamp to `0n` instead of wrapping.
function msToNs(now) {
  if (typeof now !== 'number' || !Number.isFinite(now) || now <= 0) return 0n
  if (now >= MAX_U64_MS) return MAX_U64
  const ns = BigInt(Math.round(now * 1e6))
  return ns <= 0n ? 0n : ns > MAX_U64 ? MAX_U64 : ns
}

function toBasisU64(basis, fallback) {
  if (basis === undefined || basis === null) return fallback
  if (typeof basis === 'bigint') {
    if (basis < 0n || basis > MAX_U64) throw RangeError(`Invalid edit basis (${basis})`)
    return basis
  }
  if (typeof basis === 'number' && Number.isSafeInteger(basis) && basis >= 0) return BigInt(basis)
  throw RangeError(`Invalid edit basis (${basis})`)
}

// Instantiates the `ui.web` ABI v2 surface and exposes both the standard protocol
// (`edit`, `step`, `close`) and the BloodSheet sheet bridge on the same Wasm instance.
async function openWindow(bytes, width, height, reduced) {
  const { module, instance: { exports: e } } = await WebAssembly.instantiate(bytes, {})
  if (WebAssembly.Module.imports(module).length) throw Error('Unexpected imports')
  let dead = false
  let lastFocus = 0n
  let lastFocusRev = 0n

  // Only a genuine Wasm trap (`WebAssembly.RuntimeError`) poisons the instance as dead;
  // JS-side validation or allocation errors leave the surface usable.
  function guard(fn) {
    if (dead) throw Error('Blood Wasm surface trapped and must be reopened')
    try {
      return fn()
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        dead = true
        throw formatTrap(e, err)
      }
      throw err
    }
  }

  function alloc(bytesLen) {
    if (!Number.isSafeInteger(bytesLen) || bytesLen <= 0 || bytesLen > MAX_I32) {
      throw RangeError(`Wasm allocation size exceeds 32-bit limit (${bytesLen} bytes)`)
    }
    const ptr = e.blood_alloc(bytesLen, 16) >>> 0
    if (!ptr) throw Error(`Wasm allocation failed (${bytesLen} bytes)`)
    if (ptr + bytesLen > e.memory.buffer.byteLength) {
      throw RangeError(`Wasm allocation out of bounds (${bytesLen} bytes at ${ptr})`)
    }
    return ptr
  }

  function makePlane(stride, readFn) {
    return { stride, readFn, ptr: 0, cap: 0 }
  }

  function ensurePlane(plane, count) {
    if (!Number.isSafeInteger(count) || count < 0 || count > 0xffffffff) {
      throw RangeError(`Invalid plane count (${count})`)
    }
    if (count <= plane.cap) return
    let next = plane.cap > 0 ? plane.cap : 16
    while (next < count) next *= 2
    let bytesLen = next * plane.stride
    if (!Number.isSafeInteger(bytesLen) || bytesLen > MAX_I32) {
      const exact = count * plane.stride
      if (!Number.isSafeInteger(exact) || exact > MAX_I32) {
        throw RangeError(`Plane byte size exceeds 32-bit limit (${count} * ${plane.stride})`)
      }
      next = count
      bytesLen = exact
    }
    if (plane.ptr) {
      e.blood_free(plane.ptr, plane.cap * plane.stride)
      plane.ptr = 0
      plane.cap = 0
    }
    const ptr = alloc(bytesLen)
    plane.ptr = ptr
    plane.cap = next
  }

  // Returns the number of valid items written into `plane.ptr` (in `0..count`).
  // `read_surface_*` copies only when `cap >= n` and returns `n` (or `0` on failure),
  // so `got > plane.cap` means zero items were copied and stale heap bytes must stay hidden.
  function pull(plane, count) {
    if (count === 0) return 0
    ensurePlane(plane, count)
    const got = plane.readFn(handle, plane.ptr, plane.cap) >>> 0
    if (got > plane.cap) return 0
    return got < count ? got : count
  }

  if (typeof e.__wasm_call_ctors === 'function') guard(() => e.__wasm_call_ctors())
  const handle = guard(() => e.open_surface(width, height, reduced ? 1 : 0))
  if (!handle) throw Error('Failed to open window')

  let headerPtr
  try {
    headerPtr = guard(() => alloc(HEADER_BYTES))
  } catch (err) {
    if (!dead && typeof e.close_surface === 'function') {
      try { e.close_surface(handle) } catch {}
    }
    throw err
  }
  const planes = {
    quads: makePlane(STRIDE.quad, e.read_surface_quads),
    tris: makePlane(STRIDE.tri, e.read_surface_tris),
    icons: makePlane(STRIDE.icon, e.read_surface_icons),
    runs: makePlane(STRIDE.run, e.read_surface_runs),
    glyphs: makePlane(STRIDE.glyph, e.read_surface_glyphs),
    strokes: makePlane(STRIDE.stroke, e.read_surface_strokes),
    images: makePlane(STRIDE.image, e.read_surface_images),
    clips: makePlane(STRIDE.clip, e.read_surface_clips),
    text: makePlane(1, e.read_surface_text),
    controls: makePlane(STRIDE.control, e.read_surface_controls),
    names: makePlane(1, e.read_surface_names),
    surfaces: makePlane(STRIDE.surface, e.read_surface_surfaces),
    input: makePlane(1, null),
  }

  // Zero-copy view directly into Wasm linear memory. Valid only until the next `step()`,
  // `edit()`, or `close()` call, which may reuse the buffer or detach `memory.buffer` on
  // `memory.grow`. Callers keeping bytes across frames must copy with `.slice()`.
  function viewBytes(plane, count) {
    if (count === 0 || !plane.ptr) return EMPTY_U8
    return new Uint8Array(e.memory.buffer, plane.ptr, count * plane.stride)
  }

  function readControls(buffer, count, nameBytes) {
    const controls = []
    for (let i = 0; i < count; i++) {
      const p = planes.controls.ptr + i * STRIDE.control
      const d = new DataView(buffer, p, STRIDE.control)
      const at = d.getUint32(A11Y.labelAt, true), len = d.getUint32(A11Y.labelLen, true)
      const vat = d.getUint32(A11Y.valueAt, true), vlen = d.getUint32(A11Y.valueLen, true)
      if (at + len > nameBytes || vat + vlen > nameBytes) throw Error('Invalid name range')
      const flags = d.getUint8(A11Y.flags)
      controls.push({
        id: d.getBigUint64(A11Y.id, true),
        role: d.getUint8(A11Y.role),
        flags,
        overlay: !!(flags & CTRL_OVERLAY),
        posInSet: d.getUint32(A11Y.posInSet, true),
        setSize: d.getUint32(A11Y.setSize, true),
        value: decoder.decode(new Uint8Array(buffer, planes.names.ptr + vat, vlen)),
        name: decoder.decode(new Uint8Array(buffer, planes.names.ptr + at, len)),
        rect: new Float32Array(buffer, p + A11Y.x, 4).slice(),
      })
    }
    return controls
  }

  function readSurfaces(buffer, count) {
    const out = []
    for (let i = 0; i < count; i++) {
      const p = planes.surfaces.ptr + i * STRIDE.surface
      const d = new DataView(buffer, p, STRIDE.surface)
      const flags = d.getUint32(SURFACE.flags, true)
      out.push({
        slotId: d.getUint32(SURFACE.slotId, true),
        visible: !!(flags & SURFACE_VISIBLE),
        overlay: !!(flags & SURFACE_OVERLAY),
        rect: [d.getFloat32(SURFACE.x, true), d.getFloat32(SURFACE.y, true), d.getFloat32(SURFACE.w, true), d.getFloat32(SURFACE.h, true)],
        radii: [d.getFloat32(SURFACE.tl, true), d.getFloat32(SURFACE.tr, true), d.getFloat32(SURFACE.br, true), d.getFloat32(SURFACE.bl, true)],
        clip: [d.getFloat32(SURFACE.clipX, true), d.getFloat32(SURFACE.clipY, true), d.getFloat32(SURFACE.clipW, true), d.getFloat32(SURFACE.clipH, true)],
      })
    }
    return out
  }

  // Calls a Blood `[u8]` parameter with a temporary Wasm allocation, always freeing in `finally`.
  function withBytes(bytes, fn) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    return guard(() => {
      const len = view.length
      if (len === 0) return fn(0, 0)
      if (!Number.isSafeInteger(len) || len > MAX_I32) {
        throw RangeError(`Wasm byte slice exceeds 32-bit limit (${len} bytes)`)
      }
      const ptr = alloc(len)
      try {
        new Uint8Array(e.memory.buffer, ptr, len).set(view)
        return fn(ptr, len)
      } finally {
        e.blood_free(ptr, len)
      }
    })
  }

  // Copies a Blood-owned `[u8]` out via `<prefix>_len` + `<prefix>_copy`, returning a stable copy.
  function copyOut(lenFnName, copyFnName) {
    const lenFn = e[lenFnName]
    const copyFn = e[copyFnName]
    if (typeof lenFn !== 'function' || typeof copyFn !== 'function') return null
    return guard(() => {
      const total = lenFn(handle) >>> 0
      if (total === 0) return EMPTY_U8
      if (total > MAX_I32) throw RangeError(`Wasm copy size exceeds 32-bit limit (${total} bytes)`)
      const ptr = alloc(total)
      try {
        const got = copyFn(handle, ptr, total) >>> 0
        const n = got < total ? got : total
        const buffer = e.memory.buffer
        if (ptr + n > buffer.byteLength) throw RangeError('Wasm copy out of bounds')
        return new Uint8Array(buffer, ptr, n).slice()
      } finally {
        e.blood_free(ptr, total)
      }
    })
  }

  return {
    get dead() { return dead },
    exports: e,
    handle,
    hasExport(name) { return typeof e[name] === 'function' },
    importCsv(bytes) {
      const fn = e.sheet_import_csv
      if (typeof fn !== 'function') return null
      return withBytes(bytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    exportCsv() {
      return copyOut('sheet_export_csv_len', 'sheet_export_csv_copy')
    },
    exportCsvSafe() {
      return copyOut('sheet_export_csv_safe_len', 'sheet_export_csv_copy')
        || copyOut('sheet_export_csv_len', 'sheet_export_csv_copy')
    },
    exportPrintCsv() {
      return copyOut('sheet_export_print_csv_len', 'sheet_export_csv_copy')
        || copyOut('sheet_export_csv_len', 'sheet_export_csv_copy')
    },
    importXlsx(bytes) {
      const fn = e.sheet_import_xlsx
      if (typeof fn !== 'function') return null
      return withBytes(bytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    importReportFlags() {
      const fn = e.sheet_import_report_flags
      if (typeof fn !== 'function') return 0
      return fn(handle) >>> 0
    },
    importReportText() {
      const raw = copyOut('sheet_import_report_len', 'sheet_import_report_copy')
      return raw ? decoder.decode(raw) : ''
    },
    exportSchemaJson(includeHeaders = true) {
      const lenFn = includeHeaders ? 'sheet_export_schema_len' : 'sheet_export_schema_strict_len'
      const raw = copyOut(lenFn, 'sheet_export_schema_copy')
      return raw ? decoder.decode(raw) : ''
    },
    exportXlsx() {
      return copyOut('sheet_export_xlsx_len', 'sheet_export_xlsx_copy')
    },
    exportXlsxSilent() {
      const lenFn = typeof e.sheet_export_xlsx_autosave_len === 'function'
        ? 'sheet_export_xlsx_autosave_len'
        : 'sheet_export_xlsx_len'
      return copyOut(lenFn, 'sheet_export_xlsx_copy')
    },
    importOds(bytes) {
      const fn = e.sheet_import_ods
      if (typeof fn !== 'function') return null
      return withBytes(bytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    exportOds() {
      return copyOut('sheet_export_ods_len', 'sheet_export_ods_copy')
    },
    exportPdf() {
      return copyOut('sheet_export_pdf_len', 'sheet_export_pdf_copy')
    },
    importParquet(bytes) {
      const fn = e.sheet_import_parquet
      if (typeof fn !== 'function') return null
      return withBytes(bytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    importSqlite(bytes) {
      const fn = e.sheet_import_sqlite
      if (typeof fn !== 'function') return null
      return withBytes(bytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    exportSqlite() {
      return copyOut('sheet_export_sqlite_len', 'sheet_export_sqlite_copy')
    },
    importJson(bytes) {
      const fn = e.sheet_import_json
      if (typeof fn !== 'function') return null
      return withBytes(bytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    exportJson() {
      return copyOut('sheet_export_json_len', 'sheet_export_json_copy')
    },
    exportBsheet(pwdBytes, saltNonceBytes) {
      const lenFn = e.sheet_export_bsheet_len
      const copyFn = e.sheet_export_bsheet_copy
      if (typeof lenFn !== 'function' || typeof copyFn !== 'function') return null
      return guard(() => {
        const pLen = pwdBytes.length
        const snLen = saltNonceBytes.length
        if (pLen === 0 || snLen !== 28) return null
        const pPtr = alloc(pLen)
        const snPtr = alloc(snLen)
        let outLen = 0
        try {
          new Uint8Array(e.memory.buffer, pPtr, pLen).set(pwdBytes)
          new Uint8Array(e.memory.buffer, snPtr, snLen).set(saltNonceBytes)
          outLen = lenFn(handle, pPtr, pLen, snPtr, snLen) >>> 0
        } finally {
          e.blood_free(snPtr, snLen)
          e.blood_free(pPtr, pLen)
        }
        if (outLen === 0) return null
        const outPtr = alloc(outLen)
        try {
          const got = copyFn(handle, outPtr, outLen) >>> 0
          return new Uint8Array(e.memory.buffer, outPtr, Math.min(got, outLen)).slice()
        } finally {
          e.blood_free(outPtr, outLen)
        }
      })
    },
    importBsheet(dataBytes, pwdBytes) {
      const fn = e.sheet_import_bsheet
      if (typeof fn !== 'function') return null
      return guard(() => {
        const dLen = dataBytes.length
        const pLen = pwdBytes.length
        if (dLen === 0 || pLen === 0) return 0xffffffff
        const dPtr = alloc(dLen)
        const pPtr = alloc(pLen)
        try {
          new Uint8Array(e.memory.buffer, dPtr, dLen).set(dataBytes)
          new Uint8Array(e.memory.buffer, pPtr, pLen).set(pwdBytes)
          return fn(handle, dPtr, dLen, pPtr, pLen) >>> 0
        } finally {
          e.blood_free(pPtr, pLen)
          e.blood_free(dPtr, dLen)
        }
      })
    },
    exportBsheetWithKey(keyBytes, saltNonceBytes, iters) {
      const lenFn = e.sheet_export_bsheet_with_key_len
      const copyFn = e.sheet_export_bsheet_copy
      if (typeof lenFn !== 'function' || typeof copyFn !== 'function') return null
      return guard(() => {
        const kLen = keyBytes.length
        const snLen = saltNonceBytes.length
        if (kLen !== 32 || snLen !== 28) return null
        const kPtr = alloc(kLen)
        const snPtr = alloc(snLen)
        let outLen = 0
        try {
          new Uint8Array(e.memory.buffer, kPtr, kLen).set(keyBytes)
          new Uint8Array(e.memory.buffer, snPtr, snLen).set(saltNonceBytes)
          outLen = lenFn(handle, kPtr, kLen, snPtr, snLen, iters) >>> 0
        } finally {
          new Uint8Array(e.memory.buffer, kPtr, kLen).fill(0)
          e.blood_free(snPtr, snLen)
          e.blood_free(kPtr, kLen)
        }
        if (outLen === 0) return null
        const outPtr = alloc(outLen)
        try {
          const got = copyFn(handle, outPtr, outLen) >>> 0
          return new Uint8Array(e.memory.buffer, outPtr, Math.min(got, outLen)).slice()
        } finally {
          e.blood_free(outPtr, outLen)
        }
      })
    },
    importBsheetWithKey(dataBytes, keyBytes) {
      const fn = e.sheet_import_bsheet_with_key
      if (typeof fn !== 'function') return null
      return guard(() => {
        const dLen = dataBytes.length
        const kLen = keyBytes.length
        if (dLen === 0 || kLen !== 32) return 0xffffffff
        const dPtr = alloc(dLen)
        const kPtr = alloc(kLen)
        try {
          new Uint8Array(e.memory.buffer, dPtr, dLen).set(dataBytes)
          new Uint8Array(e.memory.buffer, kPtr, kLen).set(keyBytes)
          return fn(handle, dPtr, dLen, kPtr, kLen) >>> 0
        } finally {
          new Uint8Array(e.memory.buffer, kPtr, kLen).fill(0)
          e.blood_free(kPtr, kLen)
          e.blood_free(dPtr, dLen)
        }
      })
    },
    copyMarkdown() {
      return copyOut('sheet_copy_markdown_len', 'sheet_copy_markdown_copy')
    },
    exportChartSvg() {
      return copyOut('sheet_export_chart_svg_len', 'sheet_export_chart_svg_copy')
    },
    runSql(queryBytes) {
      const fn = e.sheet_run_sql
      if (typeof fn !== 'function') return null
      return withBytes(queryBytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    takePendingAction() {
      const fn = e.sheet_take_pending_action
      if (typeof fn !== 'function') return 0
      return guard(() => fn(handle) >>> 0)
    },
    copySelectionTsv() {
      return copyOut('sheet_copy_selection_tsv_len', 'sheet_copy_selection_tsv_copy')
    },
    pasteTsv(bytes) {
      const fn = e.sheet_paste_tsv
      if (typeof fn !== 'function') return null
      return withBytes(bytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    activeName() {
      const bytes = copyOut('sheet_active_name_len', 'sheet_active_name_copy')
      return bytes ? decoder.decode(bytes) : ''
    },
    isDarkTheme() {
      const fn = e.sheet_is_dark_theme
      if (typeof fn !== 'function') return true
      return guard(() => (fn(handle) >>> 0) !== 0)
    },
    beginType(bytes) {
      const fn = e.sheet_begin_type
      if (typeof fn !== 'function') return 0
      return withBytes(bytes, (ptr, len) => fn(handle, ptr, len) >>> 0)
    },
    editRev() {
      const fn = e.sheet_edit_rev
      if (typeof fn !== 'function') return 0
      return guard(() => fn(handle) >>> 0)
    },
    setTodaySerial(todaySerial, nowSerial) {
      const fn = e.sheet_set_today_serial
      if (typeof fn !== 'function') return 0
      return guard(() => fn(handle, todaySerial, nowSerial) >>> 0)
    },
    autocompleteKey(keyCode) {
      const fn = e.sheet_autocomplete_key
      if (typeof fn !== 'function') return 0
      return guard(() => fn(handle, keyCode) >>> 0)
    },
    undo() {
      const fn = e.sheet_undo
      if (typeof fn !== 'function') return 0
      return guard(() => fn(handle) >>> 0)
    },
    redo() {
      const fn = e.sheet_redo
      if (typeof fn !== 'function') return 0
      return guard(() => fn(handle) >>> 0)
    },
    edit(now, id, command, anchor, caret, data = '', basis = undefined) {
      const payload = encoder.encode(data)
      if (payload.length > MAX_EDIT_BYTES) return false
      const nowNs = msToNs(now)
      const basisRev = toBasisU64(basis, id === lastFocus ? lastFocusRev : 0n)
      return guard(() => {
        ensurePlane(planes.input, Math.max(payload.length, 1))
        if (payload.length > 0) new Uint8Array(e.memory.buffer, planes.input.ptr, payload.length).set(payload)
        return !!e.edit_surface(
          handle, id, nowNs, basisRev, command, anchor, caret,
          planes.input.ptr, payload.length,
        )
      })
    },
    close() {
      if (dead) return
      dead = true
      e.close_surface(handle)
      e.blood_free(headerPtr, HEADER_BYTES)
      for (const plane of Object.values(planes)) {
        if (plane.ptr) {
          e.blood_free(plane.ptr, plane.cap * plane.stride)
          plane.ptr = 0
          plane.cap = 0
        }
      }
    },
    // Returns the stepped frame snapshot. Borrowed `Uint8Array` plane views are invalidated
    // (or detached if Wasm linear memory grows) on the next `step()`, `edit()`, or `close()`.
    step(now, kind = 0, mods = 0, a = 0, b = 0) {
      const nowNs = msToNs(now)
      return guard(() => {
        const ok = e.step_surface(
          handle, nowNs, kind, mods, a, b, headerPtr, HEADER_WORDS,
        )
        if (!ok) throw Error('Surface rejected frame')
        const hv = new DataView(e.memory.buffer, headerPtr, HEADER_BYTES)
        const abi = hv.getUint32(HEADER.abi, true)
        if (abi !== ABI_VERSION) throw Error(`Unsupported ui_web ABI version ${abi}`)
        const flags = hv.getUint32(HEADER.flags, true)
        const wantQuads = hv.getUint32(HEADER.quads, true)
        const wantTris = hv.getUint32(HEADER.tris, true)
        const wantIcons = hv.getUint32(HEADER.icons, true)
        const wantRuns = hv.getUint32(HEADER.runs, true)
        const wantGlyphs = hv.getUint32(HEADER.glyphs, true)
        const wantStrokes = hv.getUint32(HEADER.strokes, true)
        const wantImages = hv.getUint32(HEADER.images, true)
        const wantClips = hv.getUint32(HEADER.clips, true)
        const wantText = hv.getUint32(HEADER.textBytes, true)
        const wantCtrl = hv.getUint32(HEADER.controls, true)
        const wantNames = hv.getUint32(HEADER.nameBytes, true)
        const wantSurf = hv.getUint32(HEADER.surfaces, true)
        const focus = hv.getBigUint64(HEADER.focus, true)
        const deadlineNs = hv.getBigUint64(HEADER.deadlineNs, true)
        const anchor = hv.getUint32(HEADER.selectionAnchor, true)
        const caret = hv.getUint32(HEADER.selectionCaret, true)
        const glassLayers = hv.getUint32(HEADER.glassLayers, true)
        const glyphLayers = hv.getUint32(HEADER.glyphLayers, true)
        const focusRev = hv.getBigUint64(HEADER.focusRev, true)
        const hasFocusValue = !(flags & FLAG_QUIT) && !!(flags & FLAG_HAS_FOCUS_VALUE)
        const focusValueAt = hasFocusValue ? hv.getUint32(HEADER.focusValueAt, true) : 0
        const focusValueLen = hasFocusValue ? hv.getUint32(HEADER.focusValueLen, true) : 0

        const nq = pull(planes.quads, wantQuads)
        const nt = pull(planes.tris, wantTris)
        const ni = pull(planes.icons, wantIcons)
        const nr = pull(planes.runs, wantRuns)
        const ng = pull(planes.glyphs, wantGlyphs)
        const ns = pull(planes.strokes, wantStrokes)
        const nim = pull(planes.images, wantImages)
        const nc = pull(planes.clips, wantClips)
        const ntext = pull(planes.text, wantText)
        const nctrl = pull(planes.controls, wantCtrl)
        const nnames = pull(planes.names, wantNames)
        const nsurf = pull(planes.surfaces, wantSurf)

        // Refresh memory.buffer after any blood_alloc that may have called memory.grow.
        const buffer = e.memory.buffer
        const clips = viewBytes(planes.clips, nc)
        const controls = readControls(buffer, nctrl, nnames)
        const surfaces = readSurfaces(buffer, nsurf)
        const runs = readRuns(buffer, planes.runs.ptr, nr, planes.text.ptr, ntext, clips, nc)
        let focusValue = null
        if (hasFocusValue) {
          if (focusValueAt + focusValueLen > ntext) throw Error('Invalid focus value range')
          focusValue = focusValueLen > 0
            ? decoder.decode(new Uint8Array(buffer, planes.text.ptr + focusValueAt, focusValueLen))
            : ''
        }
        lastFocus = focus
        lastFocusRev = focusRev
        return {
          abi,
          quit: !!(flags & FLAG_QUIT),
          selection: [anchor, caret],
          controls,
          surfaces,
          ring: !!(flags & FLAG_RING),
          modal: !(flags & FLAG_QUIT) && !!(flags & FLAG_MODAL),
          wakeup: decodeWakeup(flags, deadlineNs),
          focus,
          focusRev,
          focusValue,
          glassLayers,
          glyphLayers,
          memoryBytes: buffer.byteLength,
          quads: viewBytes(planes.quads, nq), count: nq,
          tris: viewBytes(planes.tris, nt), triCount: nt,
          icons: viewBytes(planes.icons, ni), iconCount: ni,
          glyphs: viewBytes(planes.glyphs, ng), glyphCount: ng,
          strokes: viewBytes(planes.strokes, ns), strokeCount: ns,
          images: viewBytes(planes.images, nim), imageCount: nim,
          clips, clipCount: nc,
          text: viewBytes(planes.text, ntext), textBytes: ntext,
          names: viewBytes(planes.names, nnames), nameBytes: nnames,
          runBytes: viewBytes(planes.runs, nr),
          runs,
        }
      })
    },
  }
}

const ev = { resize: EV.resize, move: EV.move, down: EV.down, up: EV.up, scroll: EV.scroll, key: EV.key, cancel: EV.blur, access: EV.a11yAction }
const press = A11Y_ACT.press, focus = A11Y_ACT.focus
const el = id => document.getElementById(id)
const posFinite = v => Number.isFinite(v) && v > 0 ? v : 0
const clampI32 = v => v > 0x7fffffff ? 0x7fffffff : v < -0x80000000 ? -0x80000000 : (Math.round(v) || 0)
const isInputElement = node => !!node && (typeof HTMLInputElement !== 'undefined' ? node instanceof HTMLInputElement : node.tagName === 'INPUT')
const isEditableTarget = node => isInputElement(node) || (!!node && (node.tagName === 'TEXTAREA' || !!node.isContentEditable))
const isTextTarget = node => isEditableTarget(node) || (!!node && node.tagName === 'SELECT')
const f32Scratch = new Float32Array(1)
const u32Scratch = new Uint32Array(f32Scratch.buffer)

// Dual 32-bit FNV-1a snapshot of the rendered frame's geometry, text, and metadata planes,
// evaluated only around synchronous `EV.scroll` steps when `captureScroll` is false so unconsumed
// wheel/page-key events fall through to the host page without changing the ABI v2 wire contract.
function frameDigest(frame) {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  const mix = v => {
    const x = v >>> 0
    h1 = Math.imul(h1 ^ x, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ ((x >>> 16) | (x << 16)), 0x85ebca6b) >>> 0
  }
  const mixF32 = v => { f32Scratch[0] = v; mix(u32Scratch[0]) }
  const mixBytes = (view, count, stride) => {
    const n = (count || 0) * stride
    mix(n)
    if (!n || !view) return
    const len = Math.min(n, view.byteLength)
    const u8 = view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, len)
    let i = 0
    for (; i + 4 <= len; i += 4) {
      mix(u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24))
    }
    for (; i < len; i++) mix(u8[i])
  }
  const mixStr = s => {
    if (!s) { mix(0); return }
    mix(s.length)
    for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i))
  }
  mixBytes(frame.quads, frame.count, STRIDE.quad)
  mixBytes(frame.tris, frame.triCount, STRIDE.tri)
  mixBytes(frame.icons, frame.iconCount, STRIDE.icon)
  mixBytes(frame.glyphs, frame.glyphCount, STRIDE.glyph)
  mixBytes(frame.strokes, frame.strokeCount, STRIDE.stroke)
  mixBytes(frame.images, frame.imageCount, STRIDE.image)
  mixBytes(frame.clips, frame.clipCount, STRIDE.clip)
  mixBytes(frame.text, frame.textBytes, 1)
  mixBytes(frame.names, frame.nameBytes, 1)
  mixBytes(frame.runBytes, frame.runBytes ? frame.runBytes.byteLength : 0, 1)
  const runs = frame.runs
  mix(runs ? runs.length : 0)
  if (runs) {
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]
      mixF32(r.x); mixF32(r.y); mixF32(r.w); mixF32(r.h)
      if (r.bounds) { mix(1); mixF32(r.bounds[0]); mixF32(r.bounds[1]); mixF32(r.bounds[2]); mixF32(r.bounds[3]) } else mix(0)
      if (r.radii) { mix(1); mixF32(r.radii[0]); mixF32(r.radii[1]); mixF32(r.radii[2]); mixF32(r.radii[3]) } else mix(0)
      mixF32(r.size); mix(r.face); mix(r.align); mix(r.overlay ? 1 : 0)
      mixStr(r.ink); mixStr(r.text)
    }
  }
  const ctrls = frame.controls
  mix(ctrls ? ctrls.length : 0)
  if (ctrls) {
    for (let i = 0; i < ctrls.length; i++) {
      const c = ctrls[i]
      mix(Number(c.id & 0xffffffffn)); mix(Number((c.id >> 32n) & 0xffffffffn))
      mix(c.role); mix(c.flags); mix(c.posInSet || 0); mix(c.setSize || 0)
      mixF32(c.rect[0]); mixF32(c.rect[1]); mixF32(c.rect[2]); mixF32(c.rect[3])
      mixStr(c.name); mixStr(c.value)
    }
  }
  mix(frame.modal ? 1 : 0)
  const surfs = frame.surfaces
  mix(surfs ? surfs.length : 0)
  if (surfs) {
    for (let i = 0; i < surfs.length; i++) {
      const s = surfs[i]
      mix(s.slotId); mix((s.visible ? 1 : 0) | (s.overlay ? 2 : 0))
      mixF32(s.rect[0]); mixF32(s.rect[1]); mixF32(s.rect[2]); mixF32(s.rect[3])
      mixF32(s.clip[0]); mixF32(s.clip[1]); mixF32(s.clip[2]); mixF32(s.clip[3])
      if (s.radii) { mix(1); mixF32(s.radii[0]); mixF32(s.radii[1]); mixF32(s.radii[2]); mixF32(s.radii[3]) } else mix(0)
    }
  }
  mix(frame.wakeup?.kind === 'now' ? 2 : frame.wakeup?.kind === 'at' ? 1 : 0)
  return `${h1}:${h2}`
}

// The DOM is a keyboard and accessibility surface split between base (`#access`) and overlay
// (`#access-overlay`) containers. Pointer hits are resolved inside Window.input, even when
// controls cross in the middle of a spring.
function semantics(access, accessOverlay, send, commit, getPointerMode = null) {
  const containers = accessOverlay ? [access, accessOverlay] : [access]
  const nodes = new Map()
  const pendingMoves = new Map()
  const pendingBlurDrops = new Map()
  const parked = new Set()
  let syncing = false, destroyed = false, lastFocus = 0n, syncedFocus = 0n, blurring = null
  let lastSyncOwned = false, hadExternalBlur = false
  let modalOpen = false, modalReturnId = 0n, modalReturnEl = null
  let prevAccessInert = false, prevAccessAriaHidden = null
  let prevOverlayRole = null, prevOverlayAriaModal = null, prevOverlayTabIndex = null, prevOverlayAriaLabel = null
  const restoreModalAttrs = () => {
    if (!modalOpen || !accessOverlay) return
    modalOpen = false
    access.inert = !!prevAccessInert
    if (prevAccessAriaHidden === null) access.removeAttribute?.('aria-hidden')
    else access.setAttribute?.('aria-hidden', prevAccessAriaHidden)
    if (prevOverlayRole === null) accessOverlay.removeAttribute?.('role')
    else accessOverlay.setAttribute?.('role', prevOverlayRole)
    if (prevOverlayAriaModal === null) accessOverlay.removeAttribute?.('aria-modal')
    else accessOverlay.setAttribute?.('aria-modal', prevOverlayAriaModal)
    if (prevOverlayTabIndex === null) accessOverlay.removeAttribute?.('tabindex')
    else accessOverlay.setAttribute?.('tabindex', prevOverlayTabIndex)
    if (prevOverlayAriaLabel === null) accessOverlay.removeAttribute?.('aria-label')
    else accessOverlay.setAttribute?.('aria-label', prevOverlayAriaLabel)
  }
  const action = (kind, id) => send(ev.access, kind, Number(id & 0xffffffffn), Number(id >> 32n))
  const inAccess = target => !!target && containers.some(c => c.contains(target))
  const setClass = (name, on) => { for (const c of containers) c.classList.toggle(name, on) }
  const parkNode = b => {
    b.dataset.offscreen = '1'
    b.style.position = 'fixed'
    b.style.left = '-9999px'
    b.style.top = '-9999px'
    b.style.width = '1px'
    b.style.height = '1px'
    b.style.opacity = '0'
    b.style.pointerEvents = 'none'
    b.style.overflow = 'hidden'
    b.style.transform = ''
  }
  const unparkNode = b => {
    delete b.dataset.offscreen
    b.style.position = ''
    b.style.left = ''
    b.style.top = ''
    b.style.width = ''
    b.style.height = ''
    b.style.opacity = ''
    b.style.pointerEvents = ''
    b.style.overflow = ''
  }
  const clearBlurDrop = b => {
    const entry = pendingBlurDrops.get(b)
    if (!entry) return undefined
    pendingBlurDrops.delete(b)
    if (entry.timer !== null && typeof clearTimeout === 'function') clearTimeout(entry.timer)
    return entry.id
  }
  const dropNode = (id, b) => {
    parked.delete(id)
    pendingMoves.delete(id)
    clearBlurDrop(b)
    if (nodes.get(id) === b) nodes.delete(id)
    b.remove()
  }
  const scheduleBlurDrop = (id, b) => {
    if (!inAccess(b)) {
      const shouldClear = !syncing && lastFocus === id && !inAccess(document.activeElement)
      dropNode(id, b)
      if (shouldClear) action(focus, 0n)
      return
    }
    clearBlurDrop(b)
    // Keep `b` attached until `focusout` bubbles to `#access` / `#access-overlay` so an
    // external blur emits `action(focus, 0n)` before detaching; sweep on a macrotask (not a
    // microtask, which browsers run between `blur` and `focusout` while `activeElement` is
    // `body`) if a synthetic `blur` fires without a matching `focusout`.
    const entry = { id, timer: null }
    pendingBlurDrops.set(b, entry)
    if (typeof setTimeout === 'function') {
      entry.timer = setTimeout(() => {
        entry.timer = null
        if (destroyed || pendingBlurDrops.get(b) !== entry) return
        pendingBlurDrops.delete(b)
        if (!syncing && parked.has(id) && nodes.get(id) === b && !b.isComposing?.() && document.activeElement !== b) {
          const shouldClear = lastFocus === id && !inAccess(document.activeElement)
          dropNode(id, b)
          if (shouldClear) action(focus, 0n)
        }
      }, 0)
    }
  }
  const dropParked = (id, b) => {
    if (blurring === b) {
      scheduleBlurDrop(id, b)
      return
    }
    const shouldClear = !syncing && lastFocus === id && !inAccess(document.activeElement)
    dropNode(id, b)
    if (shouldClear) action(focus, 0n)
  }

  function insertPreservingFocus(b, host, ref) {
    const wasFocused = document.activeElement === b
    let saved = null, savedScroll = null
    if (wasFocused) {
      if (typeof b.setSelectionRange === 'function' && b.selectionStart != null && b.selectionEnd != null) {
        saved = { start: b.selectionStart, end: b.selectionEnd, dir: b.selectionDirection }
      }
      if (typeof b.scrollLeft === 'number') savedScroll = b.scrollLeft
    }
    b.setReparenting?.(true)
    try {
      host.insertBefore(b, ref)
      if (wasFocused) {
        b.focus({ preventScroll: true })
        if (saved) b.setSelectionRange(saved.start, saved.end, saved.dir)
        if (savedScroll !== null) b.scrollLeft = savedScroll
      }
    } finally {
      b.setReparenting?.(false)
    }
  }

  function flushPendingMove(id, b) {
    const pending = pendingMoves.get(id)
    if (!pending || destroyed || nodes.get(id) !== b || b.isComposing?.()) return
    pendingMoves.delete(id)
    const { host, idx } = pending
    const ref = host.children[idx] ?? null
    if (b.parentNode === host && (ref === b || b.nextSibling === ref)) return
    const prevSyncing = syncing
    syncing = true
    try {
      insertPreservingFocus(b, host, ref === b ? b.nextSibling : ref)
    } finally {
      syncing = prevSyncing
    }
  }

  function create(id, input) {
    const b = document.createElement(input ? 'input' : 'button')
    if (input) {
      b.syncEditor = bindEditor(
        b,
        id,
        (cid, op, anchor, caret, text, basis) => {
          if (destroyed || nodes.get(id) !== b) return
          return commit(cid, op, anchor, caret, text, basis)
        },
        () => {
          if (destroyed || nodes.get(id) !== b) return
          if (parked.has(id) && !b.isComposing?.() && (document.activeElement !== b || lastFocus !== id)) {
            dropParked(id, b)
            return
          }
          flushPendingMove(id, b)
        },
      )
      const prevBlur = b.onblur
      b.onblur = e => {
        const prevBlurring = blurring
        blurring = b
        try {
          prevBlur?.(e)
        } finally {
          blurring = prevBlurring
        }
        if (!syncing && parked.has(id) && nodes.get(id) === b && !b.isComposing?.() && !pendingBlurDrops.has(b)) {
          scheduleBlurDrop(id, b)
        }
      }
    } else b.type = 'button'
    b.dataset.id = id.toString(16).padStart(16, '0')
    b.onfocus = () => {
      if (syncing) return
      hadExternalBlur = false
      clearBlurDrop(b)
      for (const pid of [...parked]) {
        if (pid === id) continue
        const pb = nodes.get(pid)
        if (pb && !pb.isComposing?.()) dropNode(pid, pb)
      }
      setClass('pointer-focus', !!(getPointerMode && getPointerMode()))
      action(focus, id)
      if (input && !b.readOnly) {
        const end = encoder.encode(b.value).length
        commit(id, EDIT_OP.select, end, end, '', b.syncEditor.rev())
      }
    }
    if (!input) b.onclick = () => action(press, id)
    nodes.set(id, b)
    return b
  }

  const onFocusOut = e => {
    const target = e.target
    const dropId = target ? clearBlurDrop(target) : undefined
    if (!syncing && !inAccess(e.relatedTarget) && e.relatedTarget !== access.parentNode) {
      hadExternalBlur = true
    }
    const emitClear = !syncing && !inAccess(e.relatedTarget) && (dropId === undefined || lastFocus === dropId)
    if (dropId !== undefined && !syncing && parked.has(dropId) && !target.isComposing?.() && nodes.get(dropId) === target) {
      dropNode(dropId, target)
    }
    if (emitClear) action(focus, 0n)
  }
  for (const c of containers) c.addEventListener('focusout', onFocusOut)

  const sync = (frame, pointerDown) => {
    const prevSyncing = syncing
    syncing = true
    let clearedParkedFocus = false
    let restoredFocusId = 0n
    const active = document.activeElement
    const prevFocus = lastFocus
    const nextFocus = frame.focus ?? 0n
    const surfaceEl = access.parentNode
    const isSurfaceOwned = node => !!node && (inAccess(node) || (surfaceEl != null && node === surfaceEl))
    const activeWasOwned = isSurfaceOwned(active)
    const activeWasInBase = !!(active && access.contains(active))
    const activeWasInAccess = inAccess(active)
    const activeComposing = !!(activeWasInAccess && active.isComposing?.())
    // Capture the active control's ID before control reconciliation drops occluded/removed nodes.
    let activeId = 0n
    if (activeWasInAccess) {
      for (const [id, b] of nodes) {
        if (b === active) { activeId = id; break }
      }
    }
    if (activeWasOwned) hadExternalBlur = false
    try {
      lastFocus = nextFocus
      const pointerFocus = !!(pointerDown || frame.pointerFocus || (getPointerMode && getPointerMode()))
      setClass('blood-focus', !!frame.ring && !pointerFocus)
      if (pointerFocus) setClass('pointer-focus', true)
      else if (getPointerMode || frame.pointerFocus === false || frame.ring || !frame.focus) setClass('pointer-focus', false)
      const live = new Set()
      let baseIx = 0, ovIx = 0
      for (const c of frame.controls) {
        live.add(c.id)
        const isOverlay = !!(c.flags & CTRL_OVERLAY)
        const host = (isOverlay && accessOverlay) ? accessOverlay : access
        const idx = host === accessOverlay ? ovIx++ : baseIx++
        const input = c.role === ROLE.textField
        let b = nodes.get(c.id)
        if (b && input !== isInputElement(b)) { dropNode(c.id, b); b = null }
        b ??= create(c.id, input)
        if (parked.delete(c.id)) {
          clearBlurDrop(b)
          unparkNode(b)
        }
        const [x, y, w, h] = c.rect
        b.style.transform = `translate3d(${x}px,${y}px,0)`
        b.style.width = `${w}px`
        b.style.height = `${h}px`
        const disabled = !!(c.flags & A11Y_FLAG.disabled)
        if (b.disabled !== disabled) b.disabled = disabled
        const readOnly = !!(c.flags & A11Y_FLAG.readOnly)
        if (input) {
          if (b.readOnly !== readOnly) b.readOnly = readOnly
        }
        if (b.ariaLabel !== c.name) b.ariaLabel = c.name
        if (input) b.syncEditor(c, frame)
        const isPlainButton = !input && c.role !== ROLE.switch
        if (isPlainButton && (c.flags & A11Y_FLAG.selectable)) b.ariaPressed = String(!!(c.flags & A11Y_FLAG.selected))
        else b.removeAttribute('aria-pressed')
        // Only emit aria-expanded="true" on plain buttons: the 6-bit A11Y_FLAG ABI has no EXPANDABLE
        // bit, and ARIA 1.2 disallows aria-expanded on textbox/switch (and aria-posinset/aria-setsize
        // on button/switch/checkbox/textbox; posInSet/setSize stay decoded for Phase 1 set roles).
        if (isPlainButton && (c.flags & A11Y_FLAG.expanded)) b.setAttribute('aria-expanded', 'true')
        else b.removeAttribute('aria-expanded')
        b.removeAttribute('aria-posinset')
        b.removeAttribute('aria-setsize')
        const isMixedSwitch = c.role === ROLE.switch && c.value === 'mixed'
        if (c.role === ROLE.switch) {
          const wantRole = isMixedSwitch ? 'checkbox' : 'switch'
          const checked = isMixedSwitch ? 'mixed' : String(!!(c.flags & A11Y_FLAG.checked))
          if (b.role !== wantRole) b.role = wantRole
          if (b.ariaChecked !== checked) b.ariaChecked = checked
        } else if (b.role) {
          b.removeAttribute('role')
          b.removeAttribute('aria-checked')
        }
        const desc = !input && c.value && c.value !== c.name && !isMixedSwitch ? c.value : ''
        if (desc) b.setAttribute('aria-description', desc)
        else b.removeAttribute('aria-description')
        const ref = host.children[idx] ?? null
        if (b.parentNode === host && (ref === b || b.nextSibling === ref)) {
          pendingMoves.delete(c.id)
        } else if (b.parentNode && typeof host.moveBefore === 'function' && b.isConnected && host.isConnected && (!b.getRootNode || !host.getRootNode || b.getRootNode() === host.getRootNode())) {
          pendingMoves.delete(c.id)
          b.setReparenting?.(true)
          try {
            host.moveBefore(b, ref === b ? b.nextSibling : ref)
          } finally {
            b.setReparenting?.(false)
          }
        } else if (b.parentNode && b.isComposing?.()) {
          pendingMoves.set(c.id, { host, idx })
        } else {
          pendingMoves.delete(c.id)
          insertPreservingFocus(b, host, ref === b ? b.nextSibling : ref)
        }
      }
      for (const [id, b] of nodes) {
        if (live.has(id)) continue
        if (isInputElement(b) && frame.focus === id && frame.focusValue === null) {
          if (!b.readOnly) b.readOnly = true
          b.cancelComposition?.(false)
        }
        const composing = !!b.isComposing?.()
        if (isEditableTarget(b) && (composing || (document.activeElement === b && frame.focus === id))) {
          pendingMoves.delete(id)
          if (!parked.has(id)) {
            parked.add(id)
            parkNode(b)
          }
          if (frame.focus === id && frame.focusValue !== undefined && frame.focusValue !== null) {
            if (b.readOnly) b.readOnly = false
            b.syncEditor({ value: frame.focusValue }, frame)
          }
          continue
        }
        if (parked.has(id) && !composing && frame.focus === id && !inAccess(document.activeElement)) {
          clearedParkedFocus = true
        }
        dropNode(id, b)
      }
      const activeStillComposing = !!(activeWasInAccess && active.isComposing?.())
      const wantModal = !!(frame.modal && accessOverlay)
      let modalJustOpened = false
      let modalRestoreTarget = null
      let modalRestoreId = 0n
      if (wantModal && !modalOpen) {
        modalOpen = true
        modalJustOpened = true
        prevAccessInert = !!access.inert
        prevAccessAriaHidden = access.getAttribute?.('aria-hidden') ?? null
        prevOverlayRole = accessOverlay.getAttribute?.('role') ?? null
        prevOverlayAriaModal = accessOverlay.getAttribute?.('aria-modal') ?? null
        prevOverlayTabIndex = accessOverlay.getAttribute?.('tabindex') ?? null
        prevOverlayAriaLabel = accessOverlay.getAttribute?.('aria-label') ?? null
        modalReturnId = 0n
        modalReturnEl = null
        if (active && (activeWasInBase || (surfaceEl != null && active === surfaceEl))) {
          modalReturnEl = active
          modalReturnId = activeId
        } else if (activeWasInAccess) {
          modalReturnEl = surfaceEl ?? null
        }
        access.inert = true
        access.setAttribute?.('aria-hidden', 'true')
        accessOverlay.setAttribute?.('role', 'dialog')
        accessOverlay.setAttribute?.('aria-modal', 'true')
        if (prevOverlayAriaLabel === null && accessOverlay.getAttribute?.('aria-labelledby') == null) {
          accessOverlay.setAttribute?.('aria-label', 'Dialog')
        }
      } else if (!wantModal && modalOpen) {
        restoreModalAttrs()
        const savedId = modalReturnId
        const savedEl = modalReturnEl
        modalReturnId = 0n
        modalReturnEl = null
        const body = typeof document !== 'undefined' ? document.body : null
        const docEl = typeof document !== 'undefined' ? document.documentElement : null
        const canRestore = !activeStillComposing && (
          activeWasOwned || (lastSyncOwned && !hadExternalBlur && (active == null || active === body || active === docEl))
        )
        if (canRestore && (nextFocus === 0n || nextFocus === savedId)) {
          const byId = savedId !== 0n && !parked.has(savedId) ? nodes.get(savedId) ?? null : null
          let cand = savedId !== 0n ? byId : savedEl
          if (!cand || cand.dataset?.offscreen === '1' || cand.disabled || cand.isConnected === false || !isSurfaceOwned(cand)) {
            cand = surfaceEl ?? null
          }
          if (cand && typeof cand.focus === 'function') {
            modalRestoreTarget = cand
            if (byId && cand === byId) modalRestoreId = savedId
          }
        }
      }

      const focusMoved = nextFocus !== prevFocus
      if (focusMoved) syncedFocus = 0n
      const target = nextFocus !== 0n && !parked.has(nextFocus) ? nodes.get(nextFocus) ?? null : null
      const targetUsable = !!(target && !target.disabled && (!modalOpen || !access.contains(target)))
      const effectiveComposing = activeStillComposing && !(modalOpen && activeWasInBase)
      const focusDom = el => {
        if (!el || typeof el.focus !== 'function') return
        el.setReparenting?.(true)
        try {
          el.focus({ preventScroll: true })
        } finally {
          el.setReparenting?.(false)
        }
      }
      const focusOverlayFallback = () => {
        if (!accessOverlay) return
        const firstOv = [...(accessOverlay.children ?? [])].find(ch => !ch.disabled && !ch.dataset?.offscreen && typeof ch.focus === 'function')
        if (firstOv) {
          if (document.activeElement !== firstOv) focusDom(firstOv)
          for (const [id, b] of nodes) {
            if (b === firstOv) { syncedFocus = id; if (nextFocus !== id) restoredFocusId = id; break }
          }
        } else if (typeof accessOverlay.focus === 'function') {
          if (prevOverlayTabIndex === null) accessOverlay.setAttribute?.('tabindex', '-1')
          if (document.activeElement !== accessOverlay) focusDom(accessOverlay)
        } else if (surfaceEl && document.activeElement !== surfaceEl) {
          focusDom(surfaceEl)
        }
      }
      if (pointerDown) {
        if (targetUsable) {
          target.focus({ preventScroll: true })
          syncedFocus = nextFocus
        } else if (modalJustOpened && activeWasInBase) {
          focusOverlayFallback()
        }
      } else if (!effectiveComposing) {
        if (targetUsable && syncedFocus !== nextFocus && activeWasOwned) {
          if (document.activeElement !== target) focusDom(target)
          syncedFocus = nextFocus
        } else if (targetUsable && document.activeElement === target) {
          syncedFocus = nextFocus
        } else if (modalJustOpened && activeWasOwned && (!accessOverlay.contains(active) || active.isConnected === false)) {
          focusOverlayFallback()
        } else if (modalRestoreTarget && document.activeElement !== modalRestoreTarget) {
          focusDom(modalRestoreTarget)
          if (modalRestoreId !== 0n) {
            syncedFocus = modalRestoreId
            if (nextFocus === 0n) restoredFocusId = modalRestoreId
          }
        } else if (focusMoved && nextFocus === 0n && activeWasInAccess) {
          if (modalOpen) focusOverlayFallback()
          else if (surfaceEl && typeof surfaceEl.focus === 'function') focusDom(surfaceEl)
          else active.blur?.()
        } else if (modalOpen && activeWasOwned && (!accessOverlay.contains(document.activeElement) || document.activeElement?.isConnected === false)) {
          focusOverlayFallback()
        }
      }
      lastSyncOwned = isSurfaceOwned(document.activeElement)
    } finally {
      syncing = prevSyncing
    }
    if (clearedParkedFocus && !destroyed && !syncing) action(focus, 0n)
    else if (restoredFocusId !== 0n && !destroyed && !syncing) action(focus, restoredFocusId)
  }
  sync.destroy = () => {
    destroyed = true
    restoreModalAttrs()
    lastSyncOwned = false
    hadExternalBlur = false
    modalReturnId = 0n
    modalReturnEl = null
    for (const c of containers) c.removeEventListener('focusout', onFocusOut)
    for (const b of [...pendingBlurDrops.keys()]) clearBlurDrop(b)
    for (const id of [...parked]) nodes.get(id)?.remove()
    parked.clear()
    pendingMoves.clear()
    nodes.clear()
  }
  return sync
}

// 32-bit FNV-1a over a byte sequence for local autosave integrity checks.
function fnv1a32(u8) {
  let h = 0x811c9dc5
  for (let i = 0; i < u8.length; i++) {
    h = Math.imul(h ^ u8[i], 0x01000193) >>> 0
  }
  return h >>> 0
}

function showError(message) {
  const errEl = document.getElementById('error')
  if (!errEl) return
  errEl.hidden = false
  errEl.textContent = message
}

function fail(err) {
  showError(err?.message ?? String(err))
}

export async function start(opts = {}) {
  const surface = el('surface'), access = el('access'), back = el('back'), labelsEl = el('labels')
  const missing = [
    ['#surface', surface],
    ['#access', access],
    ['#back', back],
    ['#labels', labelsEl],
  ].filter(([, node]) => !node).map(([id]) => id)
  if (missing.length) {
    throw Error(`Missing required surface element: ${missing.join(', ')}`)
  }
  const captureScroll = opts?.captureScroll !== undefined
    ? !!opts.captureScroll : surface.dataset.captureScroll === 'true'
  const fixedHeight = surface.dataset.height && surface.dataset.height !== 'auto'
    ? posFinite(Number(surface.dataset.height)) : 0
  if (fixedHeight > 0) surface.style.height = `${fixedHeight}px`
  const ink = labelsEl.getContext('2d')
  const { overlayBack, overlayLabels, accessOverlay, createdIds: createdOverlayIds } = ensureOverlayCanvases(surface, access)
  const overlayInk = overlayLabels.getContext('2d')

  let startupLoss = null
  let runtimeReady = false
  const onDeviceLost = err => {
    if (!runtimeReady) {
      startupLoss ??= err
      return
    }
    failRuntime(err, true)
  }
  const [wasmRes, renRes] = await Promise.allSettled([
    load('surface.wasm').then(r => r.arrayBuffer()),
    renderer(back, onDeviceLost, overlayBack),
  ])
  let destroyRenderer = renRes.status === 'fulfilled' ? (renRes.value[2] ?? (() => {})) : () => {}
  if (wasmRes.status === 'rejected') { destroyRenderer(); throw wasmRes.reason }
  if (renRes.status === 'rejected') { throw renRes.reason }
  if (startupLoss) { destroyRenderer(); throw startupLoss }
  const bytes = wasmRes.value
  const [kind, draw] = renRes.value
  let ui
  let width = 0, height = fixedHeight || posFinite(surface.clientHeight) || 134
  let scale = 1, sendSeq = 0, raf = 0, timer = 0, pointer = null, pointerCaptured = false
  let detachWindowPointer = null, observer = null, sync = null, tornDown = false
  let lastInputWasPointer = false, lastFrame = null, lastStepNow = 0, lastInterleaved = false
  let draining = false, dragDepth = 0
  const cleanups = []

  try {
    ui = await openWindow(bytes, posFinite(surface.clientWidth), height, matchMedia('(prefers-reduced-motion: reduce)').matches)
  } catch (err) {
    destroyRenderer()
    throw err
  }
  if (startupLoss) {
    destroyRenderer()
    try { ui?.close() } catch {}
    throw startupLoss
  }
  runtimeReady = true

  function clearSchedule() {
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (timer) { clearTimeout(timer); timer = 0 }
    if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = 0 }
  }

  function paint(frame) {
    lastInterleaved = !!draw(frame, width, height, scale, { baseInk: ink, overlayInk, showShapes: true, showLabels: true })
  }

  function releasePointer() {
    if (detachWindowPointer) {
      const detach = detachWindowPointer
      detachWindowPointer = null
      detach()
    }
    if (pointer === null) return
    const id = pointer
    const wasCaptured = pointerCaptured
    pointer = null
    pointerCaptured = false
    if (!wasCaptured || typeof surface.releasePointerCapture !== 'function') return
    try {
      if (typeof surface.hasPointerCapture !== 'function' || surface.hasPointerCapture(id)) {
        surface.releasePointerCapture(id)
      }
    } catch {}
  }

  function teardown() {
    if (tornDown) return
    tornDown = true
    lastFrame = null
    lastInterleaved = false
    releasePointer()
    observer?.disconnect()
    clearSchedule()
    if (autosaveRetryTimer) { clearTimeout(autosaveRetryTimer); autosaveRetryTimer = 0 }
    if (saveStatusTimer) { clearTimeout(saveStatusTimer); saveStatusTimer = 0 }
    sync?.destroy()
    while (cleanups.length) cleanups.pop()()
    destroyRenderer()
    while (access.firstChild) access.firstChild.remove()
    while (accessOverlay.firstChild) accessOverlay.firstChild.remove()
    for (const id of createdOverlayIds) el(id)?.remove()
    try { ui?.close() } catch {}
  }

  function failRuntime(err, forceTeardown = false) {
    lastFrame = null
    lastInterleaved = false
    if (forceTeardown || ui?.dead) teardown()
    else clearSchedule()
    fail(err)
  }

  function handleOpError(err) {
    if (!err) return
    if (ui && ui.dead) failRuntime(err, true)
    else showError(err?.message ?? String(err))
  }

  function send(type = 0, mods = 0, a = 0, b = 0, now = performance.now()) {
    if (tornDown || ui.dead) return null
    const mySeq = ++sendSeq
    let frame
    lastFrame = null
    lastInterleaved = false
    try {
      if (type === ev.key) lastInputWasPointer = false
      lastStepNow = now
      frame = ui.step(now, type, mods, a, b)
      if (frame.quit) {
        teardown()
        return null
      }
      lastFrame = frame
      frame.pointerFocus = lastInputWasPointer
      paint(frame)
      sync(frame, type === ev.down)
      document.documentElement.classList.toggle('theme-light', !ui.isDarkTheme())
    } catch (err) {
      failRuntime(err, sendSeq === 1)
      return null
    }
    if (tornDown || ui.dead) return null
    if (sendSeq !== mySeq) return lastFrame
    clearSchedule()
    if (frame.wakeup.kind === 'now') {
      raf = requestAnimationFrame(() => { raf = 0; send() })
    } else if (frame.wakeup.kind === 'at') {
      const waitMs = clampTimeoutMs(frame.wakeup.deadline - performance.now())
      timer = setTimeout(() => { timer = 0; send() }, waitMs)
    }
    drainPendingActions()
    scheduleAutosaveIfDirty()
    return frame
  }

  function repaintIfInterleaved() {
    if (!lastInterleaved || !lastFrame || tornDown || ui.dead || !(width > 0 && height > 0)) return
    try {
      paint(lastFrame)
    } catch (err) {
      failRuntime(err)
    }
  }

  // Reuses the same timestamp for the preceding `EV.move` and `EV.scroll` so `route_event_tick`
  // never injects a `Tick` between them; an unconsumed scroll leaves `FrameBuffers` untouched.
  function dispatchScroll(movePt, sx, sy) {
    const now = movePt ? performance.now() : lastStepNow
    if (movePt && !send(ev.move, 0, movePt[0], movePt[1], now)) return false
    if (tornDown || ui.dead) return false
    const before = !captureScroll && lastFrame ? frameDigest(lastFrame) : null
    const after = send(ev.scroll, 0, sx, sy, now)
    if (!after) return false
    return captureScroll || (before !== null && frameDigest(after) !== before)
  }

  function resize() {
    if (tornDown || ui.dead) return
    const nextW = posFinite(surface.clientWidth)
    const nextH = fixedHeight || posFinite(surface.clientHeight)
    const rawDpr = typeof devicePixelRatio === 'number' ? posFinite(devicePixelRatio) : 0
    const nextS = Math.min(rawDpr || 1, 3)
    if (!nextW || !nextH || (nextW === width && nextH === height && nextS === scale)) return
    width = nextW
    height = nextH
    scale = nextS
    for (const canvas of surface.querySelectorAll('canvas')) {
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
    }
    send(ev.resize, 0, Math.round(width * 16), Math.round(height * 16))
  }

  function readPoint(e) {
    const box = surface.getBoundingClientRect()
    const bw = posFinite(box?.width)
    const bh = posFinite(box?.height)
    if (!bw || !bh) return null
    const x = Math.round(16 * (e.clientX - box.left) * width / bw)
    const y = Math.round(16 * (e.clientY - box.top) * height / bh)
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null
  }

  function point(type, e) {
    const pt = readPoint(e)
    if (!pt) return false
    send(type, 0, pt[0], pt[1])
    return true
  }

  function clearPointerFocus() {
    lastInputWasPointer = false
    access.classList.remove('pointer-focus')
    accessOverlay.classList.remove('pointer-focus')
  }

  let lastCopiedTsv = ''

  async function copySelectionToClipboard() {
    if (tornDown || ui.dead) return
    let bytes
    try {
      bytes = ui.copySelectionTsv()
    } catch (err) {
      handleOpError(err)
      return
    }
    if (!bytes) return
    const text = decoder.decode(bytes)
    lastCopiedTsv = text
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
      }
    } catch {
      // Keep internal clipboard fallback usable when browser clipboard permission is denied
    }
  }

  async function pasteClipboardToSheet() {
    if (tornDown || ui.dead) return
    if (!ui.hasExport('sheet_paste_tsv')) return
    let text = ''
    try {
      if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        text = await navigator.clipboard.readText()
      }
    } catch {
      text = ''
    }
    if ((!text || text.length === 0) && lastCopiedTsv.length > 0) {
      text = lastCopiedTsv
    }
    if (tornDown || ui.dead || typeof text !== 'string') return
    if (text.length === 0) return
    try {
      ui.pasteTsv(encoder.encode(text))
    } catch (err) {
      handleOpError(err)
      return
    }
    send()
  }

  function saveCsv(safe = false) {
    if (tornDown || ui.dead) return
    let bytes
    try {
      bytes = safe ? ui.exportCsvSafe() : ui.exportCsv()
    } catch (err) {
      handleOpError(err)
      return
    }
    if (!bytes) return
    let name = ''
    try {
      name = ui.activeName()
    } catch (err) {
      handleOpError(err)
      return
    }
    let fileName = String(name || 'bloodsheet').trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '')
    if (!fileName) fileName = 'bloodsheet'
    if (!/\.csv$/i.test(fileName)) fileName += '.csv'
    const blob = new Blob([bytes], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1500)
  }

  function saveBinary(bytes, ext, mime) {
    if (!bytes || bytes.length === 0) return
    let name = ''
    try {
      name = ui.activeName()
    } catch (err) {
      handleOpError(err)
      return
    }
    let fileName = String(name || 'bloodsheet').trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '')
    if (!fileName) fileName = 'bloodsheet'
    if (!fileName.toLowerCase().endsWith(ext)) fileName += ext
    const blob = new Blob([bytes], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1500)
  }

  function saveXlsx() {
    if (tornDown || ui.dead) return
    try {
      saveBinary(ui.exportXlsx(), '.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    } catch (err) {
      handleOpError(err)
    }
  }

  function saveOds() {
    if (tornDown || ui.dead) return
    try {
      saveBinary(ui.exportOds(), '.ods', 'application/vnd.oasis.opendocument.spreadsheet')
    } catch (err) {
      handleOpError(err)
    }
  }

  function savePdf() {
    if (tornDown || ui.dead) return
    try {
      saveBinary(ui.exportPdf(), '.pdf', 'application/pdf')
    } catch (err) {
      handleOpError(err)
    }
  }

  function saveSqlite() {
    if (tornDown || ui.dead) return
    try {
      saveBinary(ui.exportSqlite(), '.sqlite', 'application/x-sqlite3')
    } catch (err) {
      handleOpError(err)
    }
  }

  function saveJson() {
    if (tornDown || ui.dead) return
    try {
      saveBinary(ui.exportJson(), '.json', 'application/json;charset=utf-8')
    } catch (err) {
      handleOpError(err)
    }
  }

  function saveSchemaJson() {
    if (tornDown || ui.dead) return
    try {
      const schemaText = ui.exportSchemaJson(true)
      if (!schemaText) return
      saveBinary(encoder.encode(schemaText), '-sema.json', 'application/json;charset=utf-8')
    } catch (err) {
      handleOpError(err)
    }
  }

  function saveChartSvg() {
    if (tornDown || ui.dead) return
    try {
      saveBinary(ui.exportChartSvg(), '-grafik.svg', 'image/svg+xml;charset=utf-8')
    } catch (err) {
      handleOpError(err)
    }
  }

  function printActiveSheet() {
    if (tornDown || ui.dead) return
    try {
      const csvBytes = ui.exportPrintCsv()
      if (!csvBytes) return
      const text = decoder.decode(csvBytes).replace(/^\uFEFF/, '')
      const rows = []
      let cur = [], field = '', inQ = false
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (inQ) {
          if (ch === '"' && text[i + 1] === '"') { field += '"'; i++ }
          else if (ch === '"') inQ = false
          else field += ch
        } else if (ch === '"') { inQ = true }
        else if (ch === ',') { cur.push(field); field = '' }
        else if (ch === '\r') { /* skip */ }
        else if (ch === '\n') { cur.push(field); rows.push(cur); cur = []; field = '' }
        else field += ch
      }
      if (field.length > 0 || cur.length > 0) { cur.push(field); rows.push(cur) }
      const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const sheetTitle = (ui.activeName && ui.activeName()) || 'BloodSheet'
      const head = rows.length > 0 ? `<thead><tr>${rows[0].map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>` : ''
      const body = rows.slice(1).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')
      const html = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>${esc(sheetTitle)}</title><style>@page{size:landscape;margin:12mm}body{font-family:system-ui,-apple-system,sans-serif;color:#0f172a;margin:0}h2{font-size:15px;margin:0 0 8px}table{border-collapse:collapse;width:100%;font-size:11px}th,td{border:1px solid #cbd5e1;padding:4px 7px;text-align:left}thead th{background:#f1f5f9;font-weight:700}thead{display:table-header-group}tr{page-break-inside:avoid}.ft{margin-top:8px;font-size:10px;color:#64748b}</style></head><body><h2>${esc(sheetTitle)}</h2><table>${head}<tbody>${body}</tbody></table><div class="ft">BloodSheet · Yerel Baskı · ${new Date().toLocaleDateString('tr-TR')}</div></body></html>`
      const iframe = document.createElement('iframe')
      iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
      document.body.appendChild(iframe)
      iframe.contentDocument.open()
      iframe.contentDocument.write(html)
      iframe.contentDocument.close()
      setTimeout(() => {
        try { iframe.contentWindow.focus(); iframe.contentWindow.print() } catch (_) {}
        setTimeout(() => iframe.remove(), 2000)
      }, 150)
    } catch (err) {
      handleOpError(err)
    }
  }

  async function copyMarkdownToClipboard() {
    if (tornDown || ui.dead) return
    try {
      const bytes = ui.copyMarkdown()
      if (!bytes) return
      const text = decoder.decode(bytes)
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
      }
      send()
    } catch (err) {
      handleOpError(err)
    }
  }

  function askPassword(title, desc) {
    return new Promise(resolve => {
      const modal = el('pwd-modal')
      const titleEl = el('pwd-title')
      const descEl = el('pwd-desc')
      const inp = el('pwd-input')
      const okBtn = el('pwd-ok')
      const cancelBtn = el('pwd-cancel')
      if (!modal || !inp || !okBtn || !cancelBtn) { resolve(null); return }
      if (titleEl) titleEl.textContent = title
      if (descEl) descEl.textContent = desc
      inp.value = ''
      modal.hidden = false
      inp.focus()
      const finish = val => {
        modal.hidden = true
        okBtn.removeEventListener('click', onOk)
        cancelBtn.removeEventListener('click', onCancel)
        inp.removeEventListener('keydown', onKey)
        surface.focus?.({ preventScroll: true })
        resolve(val)
      }
      const onOk = () => finish(inp.value)
      const onCancel = () => finish(null)
      const onKey = ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); onOk() }
        else if (ev.key === 'Escape') { ev.preventDefault(); onCancel() }
      }
      okBtn.addEventListener('click', onOk)
      cancelBtn.addEventListener('click', onCancel)
      inp.addEventListener('keydown', onKey)
    })
  }

  async function deriveBsheetKey(passwordBytes, salt, iters) {
    const subtle = globalThis.crypto?.subtle
    if (!subtle) throw Error('WebCrypto PBKDF2 kullanılamıyor')
    const baseKey = await subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits'])
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iters },
      baseKey,
      256,
    )
    return new Uint8Array(bits)
  }

  async function saveBsheet() {
    if (tornDown || ui.dead) return
    const pwd = await askPassword('Şifreli Kaydet (.bsheet)', 'Bu çalışma kitabı yerel olarak ChaCha20-Poly1305 ile şifrelenir. Parolanızı unutmayın:')
    if (!pwd) return
    let key
    try {
      const saltNonce = new Uint8Array(28)
      crypto.getRandomValues(saltNonce)
      let bytes
      if (globalThis.crypto?.subtle && ui.hasExport('sheet_export_bsheet_with_key_len')) {
        showSaveStatus('Şifreleniyor (PBKDF2 600.000 tur)…', 'info', false)
        try {
          key = await deriveBsheetKey(encoder.encode(pwd), saltNonce.subarray(0, 16), BSHEET_DEFAULT_ITERS)
          if (tornDown || ui.dead) return
          bytes = ui.exportBsheetWithKey(key, saltNonce, BSHEET_DEFAULT_ITERS)
        } finally {
          if (key) key.fill(0)
          hideSaveStatus()
        }
      } else {
        bytes = ui.exportBsheet(encoder.encode(pwd), saltNonce)
      }
      if (!bytes || bytes.length === 0) {
        showError('Şifreli .bsheet oluşturulamadı.')
        return
      }
      saveBinary(bytes, '.bsheet', 'application/octet-stream')
      send()
    } catch (err) {
      handleOpError(err)
    }
  }

  function isBsheetMagic(bytes) {
    if (!bytes || bytes.length < 56) return false
    const hdr = 'BSHEET1\0'
    for (let i = 0; i < 8; i++) {
      if (bytes[i] !== hdr.charCodeAt(i)) return false
    }
    return true
  }

  function isJsonMagic(bytes) {
    if (!bytes || bytes.length < 2) return false
    let i = (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) ? 3 : 0
    while (i < bytes.length && (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 10 || bytes[i] === 13)) i++
    return i < bytes.length && (bytes[i] === 91 || bytes[i] === 123)
  }

  function isZipMagic(bytes) {
    return bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
  }

  function isParquetMagic(bytes) {
    return bytes && bytes.length >= 12
      && bytes[0] === 0x50 && bytes[1] === 0x41 && bytes[2] === 0x52 && bytes[3] === 0x31
      && bytes[bytes.length - 4] === 0x50 && bytes[bytes.length - 3] === 0x41 && bytes[bytes.length - 2] === 0x52 && bytes[bytes.length - 1] === 0x31
  }

  function isSqliteMagic(bytes) {
    if (!bytes || bytes.length < 16) return false
    const hdr = 'SQLite format 3\0'
    for (let i = 0; i < 16; i++) {
      if (bytes[i] !== hdr.charCodeAt(i)) return false
    }
    return true
  }

  async function importFile(file) {
    if (!file || tornDown || ui.dead) return
    let bytes
    try {
      bytes = new Uint8Array(await file.arrayBuffer())
    } catch (err) {
      showError(`Dosya okunamadı: ${err?.message ?? String(err)}`)
      return
    }
    if (tornDown || ui.dead) return
    const fname = file.name || ''
    const wantsBsheet = /\.bsheet$/i.test(fname) || isBsheetMagic(bytes)
    const wantsParquet = !wantsBsheet && (/\.parquet$/i.test(fname) || isParquetMagic(bytes))
    const wantsSqlite = !wantsBsheet && !wantsParquet && (/\.(sqlite|sqlite3|db)$/i.test(fname) || isSqliteMagic(bytes))
    const wantsOds = !wantsBsheet && !wantsParquet && !wantsSqlite && /\.ods$/i.test(fname)
    const wantsXlsx = !wantsBsheet && !wantsParquet && !wantsSqlite && !wantsOds && (/\.xlsx$/i.test(fname) || isZipMagic(bytes))
    const wantsJson = !wantsBsheet && !wantsParquet && !wantsSqlite && !wantsOds && !wantsXlsx && (/\.(json|ndjson)$/i.test(fname) || isJsonMagic(bytes))
    let pendingImportPill = null
    try {
      if (wantsBsheet) {
        if (!isBsheetMagic(bytes)) {
          showError('Geçersiz .bsheet dosya başlığı.')
          return
        }
        const iters = ((bytes[8] << 24) | (bytes[9] << 16) | (bytes[10] << 8) | bytes[11]) >>> 0
        if (iters < BSHEET_MIN_ITERS || iters > BSHEET_MAX_ITERS) {
          showError(`Geçersiz veya güvensiz .bsheet KDF iterasyon sayısı (${iters}).`)
          return
        }
        const pwd = await askPassword('Şifreli Dosya Aç (.bsheet)', `"${fname}" dosyasının parolasını girin:`)
        if (!pwd || tornDown || ui.dead) return
        let r
        let key
        if (globalThis.crypto?.subtle && ui.hasExport('sheet_import_bsheet_with_key')) {
          const salt = bytes.subarray(12, 28)
          showSaveStatus('Şifre çözülüyor (PBKDF2)…', 'info', false)
          try {
            key = await deriveBsheetKey(encoder.encode(pwd), salt, iters)
            if (tornDown || ui.dead) return
            r = ui.importBsheetWithKey(bytes, key)
          } finally {
            if (key) key.fill(0)
            hideSaveStatus()
          }
        } else {
          r = ui.importBsheet(bytes, encoder.encode(pwd))
        }
        if (r === 0xfffffffe) {
          showError('Hatalı parola veya değiştirilmiş .bsheet dosyası.')
        } else if (r === 0xffffffff || r === null) {
          showError('Şifreli .bsheet dosyası açılamadı.')
        }
      } else if (wantsParquet) {
        if (!ui.hasExport('sheet_import_parquet')) {
          showError('Bu derleme Parquet içe aktarmayı desteklemiyor.')
          return
        }
        ui.importParquet(bytes)
      } else if (wantsSqlite) {
        if (!ui.hasExport('sheet_import_sqlite')) {
          showError('Bu derleme SQLite içe aktarmayı desteklemiyor.')
          return
        }
        ui.importSqlite(bytes)
      } else if (wantsOds) {
        if (!ui.hasExport('sheet_import_ods')) {
          showError('Bu derleme ODS içe aktarmayı desteklemiyor.')
          return
        }
        ui.importOds(bytes)
      } else if (wantsXlsx) {
        if (!ui.hasExport('sheet_import_xlsx')) {
          showError('Bu derleme XLSX içe aktarmayı desteklemiyor.')
          return
        }
        ui.importXlsx(bytes)
        if (ui.hasExport('sheet_import_report_flags')) {
          const flags = ui.importReportFlags()
          const reportText = ui.importReportText()
          if (reportText && (flags & (1 | 2 | 16 | 32))) {
            pendingImportPill = {
              firstLine: reportText.split('\n')[0] || reportText,
              reportText,
              kind: (flags & (2 | 32)) ? 'warn' : 'info',
            }
          }
        }
      } else if (wantsJson) {
        if (!ui.hasExport('sheet_import_json')) {
          showError('Bu derleme JSON içe aktarmayı desteklemiyor.')
          return
        }
        ui.importJson(bytes)
      } else {
        if (!ui.hasExport('sheet_import_csv')) {
          showError('Bu derleme CSV içe aktarmayı desteklemiyor.')
          return
        }
        ui.importCsv(bytes)
      }
    } catch (err) {
      handleOpError(err)
      return
    }
    send()
    if (pendingImportPill) {
      const pill = el('save-status')
      if (pill) pill.title = pendingImportPill.reportText
      showSaveStatus(pendingImportPill.firstLine, pendingImportPill.kind, false, true)
    }
  }

  function openCsvPicker() {
    const input = el('csv-file-input')
    if (!input) return
    input.value = ''
    input.click()
  }

  // Local IndexedDB autosave & Multi-Workbook Manager (zero network)
  const DB_NAME = 'bloodsheet_local_v1'
  const STORE_NAME = 'workbooks'
  const BOOKS_STORE = 'saved_books'
  const SAVE_KEY = 'autosave_xlsx'
  const SLOT_A = 'autosave_slot_a'
  const SLOT_B = 'autosave_slot_b'
  const META_KEY = 'autosave_meta'
  const AUTOSAVE_DEBOUNCE_MS = 1200
  const AUTOSAVE_RETRY_MS = 5000
  const AUTOSAVE_MAX_RETRIES = 3
  const SAVE_STATUS_HIDE_MS = 6000
  let lastSavedRev = -1
  let pendingSaveRev = -1
  let autosaveTimer = 0
  let autosaveRetryTimer = 0
  let autosaveRetryCount = 0
  let autosaveInFlight = false
  let autosaveQueued = false
  let autosaveActiveWrites = 0
  let autosaveWriteChain = Promise.resolve()
  let autosaveReady = false
  let lastSlot = null
  let saveStatusTimer = 0
  let saveStatusPinned = false

  function openLocalDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null)
    return new Promise(resolve => {
      try {
        const req = indexedDB.open(DB_NAME, 2)
        req.onupgradeneeded = () => {
          const db = req.result
          if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME)
          if (!db.objectStoreNames.contains(BOOKS_STORE)) db.createObjectStore(BOOKS_STORE, { keyPath: 'name' })
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }

  function showSaveStatus(message, kind = 'info', autoHide = true, pinned = false) {
    const pill = el('save-status')
    if (!pill) return
    if (saveStatusTimer) { clearTimeout(saveStatusTimer); saveStatusTimer = 0 }
    saveStatusPinned = pinned
    const textEl = pill.querySelector('.save-status-text')
    const closeBtn = pill.querySelector('.save-status-close')
    if (textEl) textEl.textContent = message
    if (closeBtn) closeBtn.hidden = false
    pill.dataset.kind = kind
    pill.hidden = false
    if (autoHide) {
      saveStatusTimer = setTimeout(() => { saveStatusTimer = 0; saveStatusPinned = false; pill.hidden = true }, SAVE_STATUS_HIDE_MS)
    }
  }

  function hideSaveStatus(force = true) {
    if (!force && saveStatusPinned) return
    saveStatusPinned = false
    if (saveStatusTimer) { clearTimeout(saveStatusTimer); saveStatusTimer = 0 }
    const pill = el('save-status')
    if (pill) pill.hidden = true
  }

  function setBooksStatus(message, kind = 'info') {
    const status = el('books-status')
    if (!status) return
    status.textContent = message
    status.dataset.kind = kind
    status.hidden = !message
  }

  function runWriteTransaction(db, storeName, work) {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (ok, err) => {
        if (settled) return
        settled = true
        if (ok) resolve()
        else reject(err || Error('Yerel kayıt tamamlanamadı'))
      }
      try {
        const tx = db.transaction(storeName, 'readwrite')
        work(tx.objectStore(storeName))
        tx.oncomplete = () => finish(true)
        tx.onerror = () => finish(false, tx.error)
        tx.onabort = () => finish(false, tx.error)
      } catch (err) {
        finish(false, err)
      }
    })
  }

  async function writeAutosaveSlot(bytes, rev) {
    const slot = lastSlot === SLOT_A ? SLOT_B : SLOT_A
    const db = await openLocalDb()
    if (!db) throw Error('IndexedDB kullanılamıyor')
    try {
      const savedAt = Date.now()
      await runWriteTransaction(db, STORE_NAME, store => {
        store.put({
          version: 1,
          rev,
          savedAt,
          size: bytes.length,
          checksum: fnv1a32(bytes),
          bytes,
        }, slot)
        store.put({ activeSlot: slot, rev, savedAt }, META_KEY)
      })
      lastSlot = slot
    } finally {
      db.close()
    }
  }

  async function listSavedBooks() {
    const db = await openLocalDb()
    if (!db) return []
    try {
      return await new Promise(resolve => {
        const tx = db.transaction(BOOKS_STORE, 'readonly')
        const req = tx.objectStore(BOOKS_STORE).getAll()
        req.onsuccess = () => resolve((req.result || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)))
        req.onerror = () => resolve([])
      })
    } finally {
      db.close()
    }
  }

  async function saveNamedBook(name) {
    const clean = (name || '').trim()
    if (!clean || tornDown || ui.dead) return false
    let bytes
    try {
      bytes = ui.exportXlsxSilent()
    } catch {
      return false
    }
    if (!bytes || bytes.length < 4) return false
    const db = await openLocalDb()
    if (!db) return false
    try {
      await runWriteTransaction(db, BOOKS_STORE, store => {
        store.put({ name: clean, bytes, updatedAt: Date.now(), size: bytes.length })
      })
      return true
    } catch {
      return false
    } finally {
      db.close()
    }
  }

  async function deleteNamedBook(name) {
    const db = await openLocalDb()
    if (!db) return false
    try {
      await runWriteTransaction(db, BOOKS_STORE, store => { store.delete(name) })
      return true
    } catch {
      return false
    } finally {
      db.close()
    }
  }

  async function renderBooksList() {
    const listEl = el('books-list')
    if (!listEl) return
    const books = await listSavedBooks()
    listEl.textContent = ''
    if (books.length === 0) {
      const empty = document.createElement('p')
      empty.textContent = 'Henüz kayıtlı yerel çalışma kitabı yok.'
      listEl.appendChild(empty)
      return
    }
    for (const book of books) {
      const row = document.createElement('div')
      row.className = 'book-item'
      const meta = document.createElement('div')
      meta.className = 'book-meta'
      const nm = document.createElement('div')
      nm.className = 'book-name'
      nm.textContent = book.name
      const sub = document.createElement('div')
      sub.className = 'book-sub'
      const dt = new Date(book.updatedAt || Date.now()).toLocaleString('tr-TR')
      sub.textContent = `${dt} · ${(book.size / 1024).toFixed(1)} KiB`
      meta.appendChild(nm)
      meta.appendChild(sub)
      const acts = document.createElement('div')
      acts.className = 'local-modal-row'
      const openBtn = document.createElement('button')
      openBtn.type = 'button'
      openBtn.className = 'local-modal-btn primary'
      openBtn.textContent = 'Aç'
      openBtn.addEventListener('click', () => {
        const u8 = book.bytes instanceof Uint8Array ? book.bytes : new Uint8Array(book.bytes)
        ui.importXlsx(u8)
        send()
        const modal = el('books-modal')
        if (modal) modal.hidden = true
        surface.focus?.({ preventScroll: true })
      })
      const delBtn = document.createElement('button')
      delBtn.type = 'button'
      delBtn.className = 'local-modal-btn danger'
      delBtn.textContent = 'Sil'
      delBtn.addEventListener('click', async () => {
        const ok = await deleteNamedBook(book.name)
        if (ok) {
          setBooksStatus('Kitap silindi.', 'ok')
          await renderBooksList()
        } else {
          setBooksStatus('Kitap silinemedi (yerel depolama kullanılamıyor).', 'error')
        }
      })
      acts.appendChild(openBtn)
      acts.appendChild(delBtn)
      row.appendChild(meta)
      row.appendChild(acts)
      listEl.appendChild(row)
    }
  }

  let booksModalWired = false
  function openBooksModal() {
    const modal = el('books-modal')
    const inp = el('book-name-input')
    const saveBtn = el('book-save-btn')
    const closeBtn = el('books-close-btn')
    if (!modal || !inp || !saveBtn || !closeBtn) return
    if (!booksModalWired) {
      booksModalWired = true
      saveBtn.addEventListener('click', async () => {
        const ok = await saveNamedBook(inp.value)
        if (ok) {
          inp.value = ''
          setBooksStatus('Kitap yerel olarak kaydedildi.', 'ok')
          await renderBooksList()
        } else {
          setBooksStatus(inp.value.trim()
            ? 'Kitap kaydedilemedi (yerel depolama dolu veya kullanılamıyor).'
            : 'Kitap adı boş olamaz.', 'error')
        }
      })
      closeBtn.addEventListener('click', () => {
        modal.hidden = true
        surface.focus?.({ preventScroll: true })
      })
      inp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); saveBtn.click() }
        else if (ev.key === 'Escape') { ev.preventDefault(); closeBtn.click() }
      })
    }
    inp.value = ui.activeName() || 'Çalışma Kitabı'
    setBooksStatus('')
    modal.hidden = false
    void renderBooksList()
    inp.focus()
    inp.select?.()
  }

  function asUint8Array(value) {
    if (!value) return null
    if (value instanceof Uint8Array) return value
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    return null
  }

  function validAutosaveBytes(value) {
    const u8 = asUint8Array(value)
    if (!u8 || u8.length < 4 || !isZipMagic(u8)) return null
    return u8
  }

  function validSlotBytes(record) {
    const u8 = validAutosaveBytes(record?.bytes)
    if (!u8) return null
    if (record.checksum !== undefined && record.checksum !== null) {
      if (typeof record.checksum !== 'number' || (record.checksum >>> 0) !== fnv1a32(u8)) return null
    }
    return u8
  }

  async function restoreFromLocalDb() {
    if (tornDown || ui.dead || !ui.hasExport('sheet_import_xlsx')) return
    const db = await openLocalDb()
    if (!db) {
      autosaveReady = true
      lastSavedRev = ui.editRev()
      pendingSaveRev = lastSavedRev
      return
    }
    let entries
    try {
      entries = await new Promise(resolve => {
        const out = {}
        try {
          const tx = db.transaction(STORE_NAME, 'readonly')
          const store = tx.objectStore(STORE_NAME)
          for (const [key, name] of [[META_KEY, 'meta'], [SLOT_A, 'slotA'], [SLOT_B, 'slotB'], [SAVE_KEY, 'legacy']]) {
            const req = store.get(key)
            req.onsuccess = () => { out[name] = req.result || null }
            req.onerror = () => { out[name] = null }
          }
          tx.oncomplete = () => resolve(out)
          tx.onerror = () => resolve(out)
          tx.onabort = () => resolve(out)
        } catch {
          resolve(out)
        }
      })
    } finally {
      db.close()
    }
    if (tornDown || ui.dead) return
    const meta = entries?.meta || null
    const active = meta?.activeSlot === SLOT_B ? SLOT_B : SLOT_A
    const ordered = active === SLOT_A
      ? [[SLOT_A, entries?.slotA], [SLOT_B, entries?.slotB]]
      : [[SLOT_B, entries?.slotB], [SLOT_A, entries?.slotA]]
    const candidates = []
    let corrupted = false
    for (const [slot, rec] of ordered) {
      if (!rec) continue
      const bytes = validSlotBytes(rec)
      if (bytes) {
        candidates.push({ bytes, slot, savedAt: rec.savedAt || meta?.savedAt })
      } else {
        corrupted = true
      }
    }
    if (entries?.legacy) {
      const bytes = validAutosaveBytes(entries.legacy)
      if (bytes) {
        candidates.push({ bytes, slot: null, savedAt: meta?.savedAt })
      } else if (candidates.length === 0) {
        corrupted = true
      }
    }
    let restored = false
    let chosenSlot = null
    let chosenAt = null
    for (const cand of candidates) {
      try {
        ui.importXlsx(cand.bytes)
        send()
        restored = true
        chosenSlot = cand.slot
        chosenAt = cand.savedAt
        break
      } catch {
        corrupted = true
      }
    }
    lastSavedRev = ui.editRev()
    pendingSaveRev = lastSavedRev
    autosaveReady = true
    lastSlot = chosenSlot
    if (restored) {
      const stamp = new Date(chosenAt || Date.now()).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
      showSaveStatus(`Son yerel oturum geri yüklendi (${stamp})`, 'info', true)
    } else if (corrupted) {
      showSaveStatus('Yerel yedek bozuk, temiz sayfa açıldı', 'error', false)
    }
  }

  function clearAutosaveRetry() {
    if (autosaveRetryTimer) { clearTimeout(autosaveRetryTimer); autosaveRetryTimer = 0 }
  }

  function autosaveFailed() {
    autosaveRetryCount++
    if (autosaveRetryCount <= AUTOSAVE_MAX_RETRIES) {
      showSaveStatus('Yerel kayıt başarısız — tekrar denenecek', 'error', false)
      clearAutosaveRetry()
      autosaveRetryTimer = setTimeout(() => {
        autosaveRetryTimer = 0
        if (tornDown || ui.dead) return
        if (autosaveInFlight) { autosaveQueued = true; return }
        startAutosave()
      }, AUTOSAVE_RETRY_MS)
    } else {
      showSaveStatus('Yerel kayıt başarısız — dosyayı dışa aktarın', 'error', false)
    }
  }

  function onAutosaveSettled(ok) {
    if (autosaveInFlight) return
    clearAutosaveRetry()
    if (!ok) {
      autosaveFailed()
      return
    }
    autosaveRetryCount = 0
    hideSaveStatus(false)
    if (autosaveQueued) {
      autosaveQueued = false
      if (!tornDown && !ui.dead && ui.editRev() !== lastSavedRev) {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flushAutosaveSync()
        else scheduleAutosaveIfDirty()
      }
    }
  }

  function enqueueAutosave(bytes, rev) {
    autosaveActiveWrites++
    autosaveInFlight = true
    autosaveQueued = false
    pendingSaveRev = rev
    const task = autosaveWriteChain.then(() => writeAutosaveSlot(bytes, rev))
    autosaveWriteChain = task.catch(() => {})
    task.then(() => {
      if (rev > lastSavedRev) lastSavedRev = rev
      autosaveActiveWrites--
      autosaveInFlight = autosaveActiveWrites > 0
      onAutosaveSettled(true)
    }, () => {
      autosaveActiveWrites--
      autosaveInFlight = autosaveActiveWrites > 0
      onAutosaveSettled(false)
    })
  }

  function startAutosave() {
    if (!autosaveReady || tornDown || ui.dead || autosaveInFlight || !ui.hasExport('sheet_export_xlsx_len')) return
    if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = 0 }
    let bytes, rev
    try {
      rev = ui.editRev()
      bytes = ui.exportXlsxSilent()
    } catch {
      autosaveFailed()
      return
    }
    if (!bytes || bytes.length < 4 || !isZipMagic(bytes)) {
      autosaveFailed()
      return
    }
    enqueueAutosave(bytes, rev)
  }

  function scheduleAutosaveIfDirty() {
    if (!autosaveReady || tornDown || ui.dead) return
    const rev = ui.editRev()
    if (rev !== pendingSaveRev) {
      pendingSaveRev = rev
      autosaveRetryCount = 0
      clearAutosaveRetry()
      hideSaveStatus(false)
    }
    if (rev === lastSavedRev) return
    if (autosaveInFlight) {
      autosaveQueued = true
      return
    }
    if (autosaveTimer) clearTimeout(autosaveTimer)
    autosaveTimer = setTimeout(() => {
      autosaveTimer = 0
      startAutosave()
    }, AUTOSAVE_DEBOUNCE_MS)
  }

  function flushAutosaveSync() {
    if (!autosaveReady || tornDown || ui.dead || !ui.hasExport('sheet_export_xlsx_len')) return
    const rev = ui.editRev()
    if (rev === lastSavedRev) return
    if (autosaveInFlight && pendingSaveRev === rev) return
    if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = 0 }
    clearAutosaveRetry()
    let bytes
    try {
      bytes = ui.exportXlsxSilent()
    } catch {
      autosaveFailed()
      return
    }
    if (!bytes || bytes.length < 4 || !isZipMagic(bytes)) {
      autosaveFailed()
      return
    }
    enqueueAutosave(bytes, rev)
  }

  function drainPendingActions() {
    if (draining || tornDown || ui.dead) return
    if (!ui.hasExport('sheet_take_pending_action')) return
    draining = true
    try {
      for (let i = 0; i < 16; i++) {
        let action
        try {
          action = ui.takePendingAction()
        } catch (err) {
          handleOpError(err)
          break
        }
        if (!action) break
        if (action === 1) openCsvPicker()
        else if (action === 2) saveCsv(false)
        else if (action === 3) void copySelectionToClipboard()
        else if (action === 4) void pasteClipboardToSheet()
        else if (action === 5) saveXlsx()
        else if (action === 6) saveOds()
        else if (action === 7) savePdf()
        else if (action === 8) saveSqlite()
        else if (action === 9) saveJson()
        else if (action === 10) void saveBsheet()
        else if (action === 11) void copyMarkdownToClipboard()
        else if (action === 12) openBooksModal()
        else if (action === 13) saveChartSvg()
        else if (action === 14) printActiveSheet()
        else if (action === 15) saveCsv(true)
        else if (action === 16) saveSchemaJson()
      }
    } finally {
      draining = false
    }
  }

  const isRootTarget = node => !node || node === window || node === document
    || (document.body != null && node === document.body)
    || (document.documentElement != null && node === document.documentElement)
  const inSurface = node => !!node && typeof node.nodeType === 'number'
    && (node === surface || surface.contains(node) || access.contains(node) || accessOverlay.contains(node))
  const isSheetInput = node => isInputElement(node) && !node.hidden && node.id !== 'csv-file-input'
  const modsFor = e => ((e.ctrlKey || e.metaKey) ? 1 : 0) | (e.shiftKey ? 2 : 0) | (e.altKey ? 4 : 0)
  let inputDirty = false
  let lastFocusedInput = null

  function onWindowKeyDown(e) {
    if (tornDown || ui.dead) return
    const pwdModal = el('pwd-modal')
    const booksModal = el('books-modal')
    if ((pwdModal && !pwdModal.hidden) || (booksModal && !booksModal.hidden)) return
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
    const active = document.activeElement
    const inInput = isSheetInput(e.target) || isSheetInput(active)
    const mods = modsFor(e)
    const primary = e.ctrlKey || e.metaKey
    const keyName = typeof e.key === 'string' ? e.key : ''
    const lower = keyName.length === 1 ? keyName.toLowerCase() : ''
    const isZKey = lower === 'z' || e.code === 'KeyZ'
    const isYKey = lower === 'y' || e.code === 'KeyY'

    if (inInput) {
      // Allow Ctrl+Z / Ctrl+Y to undo/redo workbook actions when the user isn't mid-typing in the input!
      if (primary && !e.altKey && (isZKey || isYKey) && !inputDirty) {
        e.preventDefault()
        e.stopPropagation()
        clearPointerFocus()
        const isRedoAct = isYKey || (isZKey && e.shiftKey)
        if (isRedoAct && ui.hasExport('sheet_redo')) { ui.redo(); send() }
        else if (!isRedoAct && ui.hasExport('sheet_undo')) { ui.undo(); send() }
        else send(ev.key, mods, isZKey ? 122 : 121)
        surface.focus?.({ preventScroll: true })
        return
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Tab') && ui.hasExport('sheet_autocomplete_key')) {
        const acCode = e.key === 'ArrowDown' ? 63233 : e.key === 'ArrowUp' ? 63232 : 9
        if (ui.autocompleteKey(acCode)) {
          e.preventDefault()
          send()
          const formulaInput = access.querySelector('input')
          if (formulaInput && typeof formulaInput.setSelectionRange === 'function') {
            const end = formulaInput.value.length
            formulaInput.setSelectionRange(end, end)
          }
          return
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        inputDirty = false
        clearPointerFocus()
        send(ev.key, mods, 27)
        surface.focus?.({ preventScroll: true })
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        inputDirty = false
        clearPointerFocus()
        send(ev.key, mods, 13)
        surface.focus?.({ preventScroll: true })
        return
      }
      return
    }
    const activeOk = !active || active === document.body || active === document.documentElement || inSurface(active)
    const targetOk = inSurface(e.target) || isRootTarget(e.target)
    if (!activeOk || !targetOk) return

    if (primary && !e.altKey && !e.shiftKey && (lower === 'c' || e.code === 'KeyC')) {
      e.preventDefault()
      clearPointerFocus()
      if (!e.repeat) void copySelectionToClipboard()
      return
    }
    if (primary && !e.altKey && !e.shiftKey && (lower === 'v' || e.code === 'KeyV')) {
      e.preventDefault()
      clearPointerFocus()
      if (!e.repeat) void pasteClipboardToSheet()
      return
    }
    if (primary && !e.altKey && (isZKey || isYKey)) {
      e.preventDefault()
      clearPointerFocus()
      const isRedoAct = isYKey || (isZKey && e.shiftKey)
      if (isRedoAct && ui.hasExport('sheet_redo')) { ui.redo(); send() }
      else if (!isRedoAct && ui.hasExport('sheet_undo')) { ui.undo(); send() }
      else send(ev.key, mods, isZKey ? 122 : 121)
      return
    }

    let code = KEY_CODES[keyName]
    if (code === undefined && e.code === 'Space') code = 32
    if (code === undefined && primary && !e.altKey && (e.code === 'Backquote' || keyName === '`' || keyName === '~')) {
      code = 96
    }
    if (code !== undefined) {
      e.preventDefault()
      clearPointerFocus()
      send(ev.key, mods, code)
      return
    }
    if (keyName.length > 0 && [...keyName].length === 1) {
      e.preventDefault()
      clearPointerFocus()
      if (!primary && !e.altKey && ui.hasExport('sheet_begin_type')) {
        if (ui.beginType(encoder.encode(keyName))) {
          send()
          const targetInput = accessOverlay.querySelector('input') || access.querySelector('input')
          if (targetInput && typeof targetInput.focus === 'function') {
            targetInput.focus({ preventScroll: true })
            const end = targetInput.value.length
            targetInput.setSelectionRange?.(end, end)
          }
          return
        }
      }
      const cp = primary ? keyName.toLowerCase().codePointAt(0) : keyName.codePointAt(0)
      send(ev.key, mods, cp)
    }
  }

  const listen = (target, type, fn, opts) => {
    if (!target) return
    target.addEventListener(type, fn, opts)
    cleanups.push(() => target.removeEventListener(type, fn, opts))
  }

  try {
    const hasTabIndex = (typeof surface.getAttribute === 'function'
      ? surface.getAttribute('tabindex')
      : surface.attrs?.tabindex) != null
    const addAttrOnce = (node, name, val) => {
      const had = (typeof node.getAttribute === 'function' ? node.getAttribute(name) : node.attrs?.[name]) != null
      if (!had && typeof node.setAttribute === 'function') {
        node.setAttribute(name, val)
        cleanups.push(() => node.removeAttribute?.(name))
      }
    }
    if (!hasTabIndex && typeof surface.setAttribute === 'function') {
      surface.setAttribute('tabindex', '-1')
      cleanups.push(() => surface.removeAttribute?.('tabindex'))
    }
    addAttrOnce(back, 'aria-hidden', 'true')
    addAttrOnce(labelsEl, 'aria-hidden', 'true')
    for (const c of [access, accessOverlay]) {
      addAttrOnce(c, 'translate', 'no')
      if (c.classList && !c.classList.contains('notranslate')) {
        c.classList.add('notranslate')
        cleanups.push(() => c.classList.remove('notranslate'))
      }
    }

    sync = semantics(access, accessOverlay, send, (id, op, anchor, caret, text, basis) => {
      if (tornDown || ui.dead) return false
      lastFrame = null
      lastInterleaved = false
      try {
        const ok = ui.edit(performance.now(), id, op, anchor, caret, text, basis)
        send()
        drainPendingActions()
        return ok
      } catch (err) {
        failRuntime(err)
        return false
      }
    }, () => lastInputWasPointer)

    const onPointerUp = e => {
      if (pointer === null || pointer !== e.pointerId) return
      releasePointer()
      if (!point(ev.up, e)) send(ev.cancel)
    }
    const onPointerCancel = e => {
      if (pointer === null || pointer !== e.pointerId) return
      releasePointer()
      send(ev.cancel)
    }
    listen(surface, 'contextmenu', e => {
      if (tornDown || ui.dead) return
      if (isInputElement(e.target)) return
      e.preventDefault()
      lastInputWasPointer = true
      access.classList.add('pointer-focus')
      accessOverlay.classList.add('pointer-focus')
      const pt = readPoint(e)
      if (!pt) return
      send(ev.down, 1 << 16, pt[0], pt[1])
    })
    listen(surface, 'pointerdown', e => {
      if (tornDown) return
      lastInputWasPointer = true
      access.classList.add('pointer-focus')
      accessOverlay.classList.add('pointer-focus')
      if (pointer !== null || e.button !== 0 || !e.isPrimary) return
      if (isInputElement(e.target)) {
        if (point(ev.down, e)) send(ev.cancel)
        return
      }
      e.preventDefault()
      const pt = readPoint(e)
      if (!pt) return
      if (!access.contains(e.target) && !accessOverlay.contains(e.target) && document.activeElement !== surface) {
        surface.focus?.({ preventScroll: true })
      }
      let captured = false
      if (typeof surface.setPointerCapture === 'function') {
        try {
          surface.setPointerCapture(e.pointerId)
          captured = true
        } catch {}
      }
      pointer = e.pointerId
      pointerCaptured = captured
      const attachWindowPointerFallback = () => {
        if (detachWindowPointer) return
        const capture = { capture: true }
        window.addEventListener('pointermove', onWindowPointerMove, capture)
        window.addEventListener('pointerup', onPointerUp, capture)
        window.addEventListener('pointercancel', onPointerCancel, capture)
        detachWindowPointer = () => {
          window.removeEventListener('pointermove', onWindowPointerMove, capture)
          window.removeEventListener('pointerup', onPointerUp, capture)
          window.removeEventListener('pointercancel', onPointerCancel, capture)
        }
      }
      const onWindowPointerMove = evm => {
        if (pointer !== null && evm.pointerId === pointer) point(ev.move, evm)
      }
      if (!captured) {
        attachWindowPointerFallback()
      }
      const frame = send(ev.down, (e.shiftKey ? 2 : 0), pt[0], pt[1])
      if (frame && !tornDown && !access.contains(e.target) && !accessOverlay.contains(e.target)
          && (!frame.focus || (!access.contains(document.activeElement) && !accessOverlay.contains(document.activeElement)))
          && document.activeElement !== surface) {
        surface.focus?.({ preventScroll: true })
      }
    })
    listen(surface, 'pointermove', e => {
      if (isInputElement(e.target)) return
      if (e.isPrimary && (pointer === null || e.pointerId === pointer)) point(ev.move, e)
    })
    listen(surface, 'pointerup', onPointerUp)
    listen(surface, 'pointerleave', () => { if (pointer === null) send(ev.move, 0, -16, -16) })
    listen(surface, 'lostpointercapture', e => {
      if (pointer !== null && (e.buttons & 1) !== 0) {
        pointerCaptured = false
        if (!detachWindowPointer) {
          const capture = { capture: true }
          const onWinMove = evm => {
            if (pointer !== null && evm.pointerId === pointer) point(ev.move, evm)
          }
          window.addEventListener('pointermove', onWinMove, capture)
          window.addEventListener('pointerup', onPointerUp, capture)
          window.addEventListener('pointercancel', onPointerCancel, capture)
          detachWindowPointer = () => {
            window.removeEventListener('pointermove', onWinMove, capture)
            window.removeEventListener('pointerup', onPointerUp, capture)
            window.removeEventListener('pointercancel', onPointerCancel, capture)
          }
        }
        return
      }
      onPointerCancel(e)
    })
    listen(surface, 'pointercancel', onPointerCancel)
    listen(surface, 'wheel', e => {
      if (tornDown || ui.dead || e.defaultPrevented || e.ctrlKey || e.metaKey) return
      if (!Number.isFinite(e.deltaX) || !Number.isFinite(e.deltaY)) return
      const mult = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? (height || 600) : 1
      // EV_SCROLL uses content-motion sign (+a content right, +b content down); DOM wheel is viewport-offset.
      const dx = -e.deltaX * mult
      const dy = -e.deltaY * mult
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
      const sx = clampI32(dx * 16)
      const sy = clampI32(dy * 16)
      if ((dx === 0 && dy === 0) || (sx === 0 && sy === 0)) return
      if (dispatchScroll(readPoint(e), sx, sy)) e.preventDefault()
    }, { passive: false })

    listen(window, 'keydown', onWindowKeyDown, { capture: true })
    listen(document, 'focusin', e => {
      if (isSheetInput(e.target) && e.target !== lastFocusedInput) {
        lastFocusedInput = e.target
        inputDirty = false
      }
    })
    listen(document, 'input', e => {
      if (isSheetInput(e.target)) inputDirty = true
    })
    listen(document, 'focusout', e => {
      if (isSheetInput(e.target)) {
        inputDirty = false
        lastFocusedInput = null
      }
    })
    listen(window, 'blur', () => { inputDirty = false; releasePointer(); send(ev.cancel) })

    const fileInput = el('csv-file-input')
    listen(fileInput, 'change', () => {
      if (!fileInput) return
      const file = fileInput.files && fileInput.files[0]
      fileInput.value = ''
      if (file) void importFile(file)
    })

    const dropOverlay = el('drop-overlay')
    const setDropVisible = on => { if (dropOverlay) dropOverlay.hidden = !on }
    const hasFiles = e => {
      const dt = e.dataTransfer
      if (!dt) return false
      if (dt.files && dt.files.length > 0) return true
      const types = dt.types
      if (types) {
        for (let i = 0; i < types.length; i++) {
          if (types[i] === 'Files') return true
        }
      }
      return false
    }
    listen(window, 'dragenter', e => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth++
      setDropVisible(true)
    })
    listen(window, 'dragover', e => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      setDropVisible(true)
    })
    listen(window, 'dragleave', e => {
      if (!hasFiles(e)) return
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0 || e.relatedTarget == null) {
        dragDepth = 0
        setDropVisible(false)
      }
    })
    listen(window, 'drop', e => {
      if (!hasFiles(e) && !(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0)) return
      e.preventDefault()
      dragDepth = 0
      setDropVisible(false)
      const files = e.dataTransfer && e.dataTransfer.files
      if (files && files.length > 0) void importFile(files[0])
    })

    observer = new ResizeObserver(resize)
    observer.observe(surface)
    listen(window, 'resize', resize)
    listen(el('save-status')?.querySelector('.save-status-close'), 'click', hideSaveStatus)
    listen(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushAutosaveSync()
    })
    listen(window, 'pagehide', e => {
      flushAutosaveSync()
      if (e.persisted) return
      teardown()
    })
    resize()
    try {
      const now = new Date()
      const todaySerial = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000) + 25569
      const frac = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400
      ui.setTodaySerial(todaySerial, todaySerial + frac)
    } catch {}
    void restoreFromLocalDb()
  } catch (err) {
    teardown()
    throw err
  }
}

function registerServiceWorker() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const register = () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {})
  }
  if (document.readyState === 'complete') register()
  else window.addEventListener('load', register, { once: true })
}

if (typeof document !== 'undefined' && document.getElementById('surface')) {
  start().catch(fail)
  registerServiceWorker()
}
