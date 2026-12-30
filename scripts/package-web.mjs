import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')

const VENDOR_FILES = ['abi.js', 'trap.js', 'window.js', 'render.js', 'editor.js', 'ui.wgsl']
const HOST_FILES = ['index.html', 'app_host.js', 'manifest.webmanifest', 'icon.svg']

fs.mkdirSync(DIST, { recursive: true })

for (const name of VENDOR_FILES) {
  const src = path.join(ROOT, 'host', 'vendor', name)
  if (!fs.existsSync(src)) throw new Error(`Missing vendor asset: ${src}`)
  fs.copyFileSync(src, path.join(DIST, name))
}

for (const name of HOST_FILES) {
  const src = path.join(ROOT, 'host', name)
  if (!fs.existsSync(src)) throw new Error(`Missing host asset: ${src}`)
  fs.copyFileSync(src, path.join(DIST, name))
}

const wasmPath = path.join(DIST, 'surface.wasm')
if (!fs.existsSync(wasmPath)) {
  throw new Error(`Missing compiled Wasm binary: ${wasmPath}`)
}

const hashInputs = ['surface.wasm', ...VENDOR_FILES, ...HOST_FILES].sort()
const hasher = crypto.createHash('sha256')
for (const name of hashInputs) {
  const fullPath = path.join(DIST, name)
  if (fs.existsSync(fullPath)) {
    hasher.update(`${name}:`, 'utf8')
    hasher.update(fs.readFileSync(fullPath))
  }
}
const buildHash = hasher.digest('hex').slice(0, 12)

const swSrcPath = path.join(ROOT, 'host', 'sw.js')
const swDstPath = path.join(DIST, 'sw.js')
const swText = fs.readFileSync(swSrcPath, 'utf8')
if (!swText.includes('__BUILD_HASH__')) {
  throw new Error('host/sw.js is missing __BUILD_HASH__ placeholder')
}
const swStamped = swText.replaceAll('__BUILD_HASH__', buildHash)
if (swStamped.includes('__BUILD_HASH__') || !/CACHE_NAME\s*=\s*'bloodsheet-[0-9a-f]{12}'/.test(swStamped)) {
  throw new Error('Failed to stamp valid CACHE_NAME into dist/sw.js')
}
fs.writeFileSync(swDstPath, swStamped, 'utf8')

const wasmSizeKiB = (fs.statSync(wasmPath).size / 1024).toFixed(1)
console.log(`[package-web] dist/surface.wasm (${wasmSizeKiB} KiB)`)
console.log(`[package-web] SW cache version: bloodsheet-${buildHash}`)
console.log('[package-web] Packaged dist/ successfully.')
