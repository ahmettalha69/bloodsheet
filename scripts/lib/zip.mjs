// Pure-Node ZIP reader/writer (store + DeflateRaw) shared by BloodSheet test and demo scripts.

import assert from 'node:assert/strict'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(buf) {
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

/**
 * Builds a ZIP archive from either `[entryPath, content]` tuples or
 * `{ name, data, store?, claimedUncomp?, claimedComp? }` objects.
 */
export function buildZip(entries, opts = {}) {
  const localChunks = []
  const centralChunks = []
  let offset = 0

  for (const rawEntry of entries) {
    const entry = Array.isArray(rawEntry)
      ? { name: rawEntry[0], data: rawEntry[1] }
      : rawEntry
    const name = Buffer.from(entry.name, 'utf8')
    const raw = toBuffer(entry.data)
    const store = entry.store === true || opts.store === true
    const method = store ? 0 : 8
    const comp = store ? raw : deflateRawSync(raw)
    const crc = crc32(raw)
    const claimedUncomp = entry.claimedUncomp ?? opts.claimedUncomp ?? raw.length
    const claimedComp = entry.claimedComp ?? comp.length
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

/**
 * Reads a ZIP buffer into a `Map<string, Buffer>` (supports store and DeflateRaw).
 */
export function readZip(buf) {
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
    if (method === 0) {
      files.set(name, Buffer.from(comp))
    } else if (method === 8) {
      files.set(name, inflateRawSync(comp))
    } else {
      throw new Error(`ZIP audit: unsupported method ${method} for ${name}`)
    }
  }
  return files
}
