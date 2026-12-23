// [北台灣] OpenStreetMap 的 .osm.pbf 檔案讀取器（不用安裝套件：只用 Node 內建的 zlib）
//
// 檔案格式：一段一段的 [4 bytes 長度][BlobHeader][Blob]，Blob 裡是 zlib 壓縮的 PrimitiveBlock（protobuf）。
// 參考：https://wiki.openstreetmap.org/wiki/PBF_Format
//
// 用法：
//   for (const block of readBlocks(path)) parseBlock(block, { node, way, relation })
//   node(id, lat, lon, tags)｜way(id, tags, refs)｜relation(id, tags, members)
//   tags 是 { key: value }（沒有標籤時是 null）；refs 是 node id 陣列；members 是 [{ type, ref, role }]
//   只傳需要的 handler：沒有傳的種類直接跳過（快很多）
import { closeSync, openSync, readSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

class Pb {
  constructor(buf, pos = 0, end = buf.length) {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
  }

  get more() {
    return this.pos < this.end;
  }

  varint() {
    const buf = this.buf;
    let result = 0;
    let mul = 1;
    for (;;) {
      const b = buf[this.pos++];
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
      mul *= 128;
    }
  }

  /** zigzag：0,1,2,3 → 0,-1,1,-2 */
  svarint() {
    const n = this.varint();
    return n % 2 === 1 ? -(n + 1) / 2 : n / 2;
  }

  /** 長度＋內容：回傳 [start, end] 並往後跳 */
  span() {
    const len = this.varint();
    const start = this.pos;
    this.pos += len;
    return [start, start + len];
  }

  sub() {
    const [s, e] = this.span();
    return new Pb(this.buf, s, e);
  }

  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) {
      const len = this.varint(); // 先讀長度（this.pos += this.varint() 會用到讀之前的位置）
      this.pos += len;
    }
    else if (wire === 5) this.pos += 4;
    else throw new Error(`不認得的 protobuf wire type ${wire}`);
  }

  /** packed 的 varint 陣列（zigzag：sint） */
  packed(sint = false, out = []) {
    const [s, e] = this.span();
    const save = this.end;
    const pos = this.pos;
    this.pos = s;
    this.end = e;
    while (this.pos < e) out.push(sint ? this.svarint() : this.varint());
    this.pos = pos;
    this.end = save;
    return out;
  }
}

/** 一段一段讀出 OSMData 區塊（已解壓縮的 Buffer） */
export function* readBlocks(path) {
  const fd = openSync(path, 'r');
  const head = Buffer.alloc(4);
  let offset = 0;
  try {
    for (;;) {
      if (readSync(fd, head, 0, 4, offset) < 4) return;
      const headerLen = head.readUInt32BE(0);
      offset += 4;
      const headerBuf = Buffer.alloc(headerLen);
      readSync(fd, headerBuf, 0, headerLen, offset);
      offset += headerLen;
      const h = new Pb(headerBuf);
      let type = '';
      let size = 0;
      while (h.more) {
        const key = h.varint();
        const field = key >> 3;
        if (field === 1) {
          const [s, e] = h.span();
          type = headerBuf.toString('utf8', s, e);
        } else if (field === 3) size = h.varint();
        else h.skip(key & 7);
      }
      const blobBuf = Buffer.alloc(size);
      readSync(fd, blobBuf, 0, size, offset);
      offset += size;
      if (type !== 'OSMData') continue;
      const b = new Pb(blobBuf);
      let data = null;
      while (b.more) {
        const key = b.varint();
        const field = key >> 3;
        if (field === 1) {
          const [s, e] = b.span();
          data = blobBuf.subarray(s, e);
        } else if (field === 3) {
          const [s, e] = b.span();
          data = inflateSync(blobBuf.subarray(s, e));
        } else if (field === 4 || field === 5 || field === 7) throw new Error('不支援這種壓縮（只支援 zlib）');
        else b.skip(key & 7);
      }
      if (data) yield data;
    }
  } finally {
    closeSync(fd);
  }
}

/** 解析一個 PrimitiveBlock；handlers 沒給的種類跳過 */
export function parseBlock(buf, { node = null, way = null, relation = null } = {}) {
  const p = new Pb(buf);
  let strings = null;
  const groups = [];
  let granularity = 100;
  let latOffset = 0;
  let lonOffset = 0;
  while (p.more) {
    const key = p.varint();
    const field = key >> 3;
    if (field === 1) {
      const st = p.sub();
      strings = [];
      while (st.more) {
        const k = st.varint();
        if (k >> 3 === 1) {
          const [s, e] = st.span();
          strings.push(buf.toString('utf8', s, e));
        } else st.skip(k & 7);
      }
    } else if (field === 2) groups.push(p.span());
    else if (field === 17) granularity = p.varint();
    else if (field === 19) latOffset = p.svarint();
    else if (field === 20) lonOffset = p.svarint();
    else p.skip(key & 7);
  }
  const scale = granularity * 1e-9;
  for (const [gs, ge] of groups) {
    const g = new Pb(buf, gs, ge);
    while (g.more) {
      const key = g.varint();
      const field = key >> 3;
      if (field === 2 && node) dense(g.sub(), strings, scale, latOffset * 1e-9, lonOffset * 1e-9, node);
      else if (field === 1 && node) plainNode(g.sub(), strings, scale, latOffset * 1e-9, lonOffset * 1e-9, node);
      else if (field === 3 && way) parseWay(g.sub(), strings, way);
      else if (field === 4 && relation) parseRelation(g.sub(), strings, relation);
      else g.skip(key & 7);
    }
  }
}

/** 這個區塊裡有哪些種類（看第一個 group 就知道：Geofabrik 的檔案是 node → way → relation 排好的） */
export function blockKind(buf) {
  const p = new Pb(buf);
  while (p.more) {
    const key = p.varint();
    const field = key >> 3;
    if (field === 2) {
      const g = p.sub();
      while (g.more) {
        const k = g.varint();
        const f = k >> 3;
        if (f === 1 || f === 2) return 'node';
        if (f === 3) return 'way';
        if (f === 4) return 'relation';
        g.skip(k & 7);
      }
    } else p.skip(key & 7);
  }
  return 'empty';
}

function dense(d, strings, scale, latOff, lonOff, cb) {
  let ids = null;
  let lats = null;
  let lons = null;
  let kv = null;
  while (d.more) {
    const key = d.varint();
    const field = key >> 3;
    if (field === 1) ids = d.packed(true);
    else if (field === 8) lats = d.packed(true);
    else if (field === 9) lons = d.packed(true);
    else if (field === 10) kv = d.packed(false);
    else d.skip(key & 7);
  }
  if (!ids) return;
  let id = 0;
  let lat = 0;
  let lon = 0;
  let k = 0;
  for (let i = 0; i < ids.length; i++) {
    id += ids[i];
    lat += lats[i];
    lon += lons[i];
    let tags = null;
    if (kv) {
      while (k < kv.length && kv[k] !== 0) {
        tags ??= {};
        tags[strings[kv[k]]] = strings[kv[k + 1]];
        k += 2;
      }
      k++;
    }
    cb(id, latOff + lat * scale, lonOff + lon * scale, tags);
  }
}

function plainNode(n, strings, scale, latOff, lonOff, cb) {
  let id = 0;
  let lat = 0;
  let lon = 0;
  let keys = null;
  let vals = null;
  while (n.more) {
    const key = n.varint();
    const field = key >> 3;
    if (field === 1) id = n.svarint();
    else if (field === 2) keys = n.packed(false);
    else if (field === 3) vals = n.packed(false);
    else if (field === 8) lat = n.svarint();
    else if (field === 9) lon = n.svarint();
    else n.skip(key & 7);
  }
  cb(id, latOff + lat * scale, lonOff + lon * scale, tagsOf(keys, vals, strings));
}

function tagsOf(keys, vals, strings) {
  if (!keys?.length) return null;
  const tags = {};
  for (let i = 0; i < keys.length; i++) tags[strings[keys[i]]] = strings[vals[i]];
  return tags;
}

function parseWay(w, strings, cb) {
  let id = 0;
  let keys = null;
  let vals = null;
  let refs = null;
  while (w.more) {
    const key = w.varint();
    const field = key >> 3;
    if (field === 1) id = w.varint();
    else if (field === 2) keys = w.packed(false);
    else if (field === 3) vals = w.packed(false);
    else if (field === 8) refs = w.packed(true);
    else w.skip(key & 7);
  }
  if (refs) for (let i = 1; i < refs.length; i++) refs[i] += refs[i - 1];
  cb(id, tagsOf(keys, vals, strings), refs ?? []);
}

const MEMBER_TYPES = ['node', 'way', 'relation'];

function parseRelation(r, strings, cb) {
  let id = 0;
  let keys = null;
  let vals = null;
  let roles = null;
  let memids = null;
  let types = null;
  while (r.more) {
    const key = r.varint();
    const field = key >> 3;
    if (field === 1) id = r.varint();
    else if (field === 2) keys = r.packed(false);
    else if (field === 3) vals = r.packed(false);
    else if (field === 8) roles = r.packed(false);
    else if (field === 9) memids = r.packed(true);
    else if (field === 10) types = r.packed(false);
    else r.skip(key & 7);
  }
  const members = [];
  let ref = 0;
  for (let i = 0; i < (memids?.length ?? 0); i++) {
    ref += memids[i];
    members.push({ type: MEMBER_TYPES[types[i]] ?? 'node', ref, role: strings[roles[i]] ?? '' });
  }
  cb(id, tagsOf(keys, vals, strings), members);
}
