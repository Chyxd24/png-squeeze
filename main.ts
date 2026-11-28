// png-squeeze-01 entry — lossless PNG re-encoder for 1280x720 screenshots.
//
// For each /input/<id>/image.png the program decodes the stored PNG to RGBA, enumerates
// every lossless form the checker accepts (grey 0, grey+alpha 4, RGB 2 with a tRNS key,
// RGBA 6, palette 3 with tRNS) and writes the smallest file it can actually produce.
//
// Search budget per instance (deterministic: no clock, no randomness, no environment):
//   1. screen every form under eight row-filter strategies with zlib level 6
//   2. the best per form go on: rebuilt per-row by real zlib cost against the bytes
//      already written as a dictionary (the reference's "brute")
//   3. every surviving buffer is deflated at level 9 under several zlib strategies and
//      memLevels; the smallest file wins, ties keeping the earlier candidate.
import { inflateSync, deflateSync, constants } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const CH = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(b) {
  let c = -1;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function ihdr(w, h, ct) {
  const d = new Uint8Array(13);
  const dv = new DataView(d.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  d[8] = 8;
  d[9] = ct;
  return d;
}

/** The whole file: signature, IHDR, optional PLTE/tRNS, one IDAT, IEND. */
function assemble(w, h, ct, plte, trns, idat) {
  const parts = [SIGNATURE, chunk('IHDR', ihdr(w, h, ct))];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', idat), chunk('IEND', new Uint8Array(0)));
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Unfilter and expand the decoded PNG to RGBA (bit depth 8, no interlace). */
function decode(bytes) {
  let pos = 8;
  let w = 0, h = 0, depth = 0, ct = 0, interlace = 0;
  let plte = null, trns = null;
  const idat = [];
  while (pos + 8 <= bytes.length) {
    const len = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      w = dv.getUint32(0);
      h = dv.getUint32(4);
      depth = data[8];
      ct = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  if (depth !== 8 || interlace !== 0) throw new Error('unsupported input png');
  let total = 0;
  for (const p of idat) total += p.length;
  const z = new Uint8Array(total);
  let at = 0;
  for (const p of idat) {
    z.set(p, at);
    at += p.length;
  }
  const raw = new Uint8Array(inflateSync(z));
  const ch = CH[ct];
  const stride = w * ch;
  const bpp = ch;
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const row = px.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : px.subarray((y - 1) * stride, y * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let v = src[i];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) v += paeth(a, b, c);
      row[i] = v & 0xff;
    }
  }
  const rgba = new Uint8Array(w * h * 4);
  const keyG = ct === 0 && trns && trns.length >= 2 ? trns[1] : -1;
  const keyR = ct === 2 && trns && trns.length >= 6 ? (trns[1] << 16) | (trns[3] << 8) | trns[5] : -1;
  for (let i = 0, s = 0, d = 0; i < w * h; i++, s += ch, d += 4) {
    if (ct === 0) {
      const g = px[s];
      rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g;
      rgba[d + 3] = g === keyG ? 0 : 255;
    } else if (ct === 2) {
      const r = px[s], g = px[s + 1], b = px[s + 2];
      rgba[d] = r; rgba[d + 1] = g; rgba[d + 2] = b;
      rgba[d + 3] = ((r << 16) | (g << 8) | b) === keyR ? 0 : 255;
    } else if (ct === 3) {
      const k = px[s];
      rgba[d] = plte[k * 3];
      rgba[d + 1] = plte[k * 3 + 1];
      rgba[d + 2] = plte[k * 3 + 2];
      rgba[d + 3] = trns && k < trns.length ? trns[k] : 255;
    } else if (ct === 4) {
      const g = px[s];
      rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = px[s + 1];
    } else {
      rgba[d] = px[s]; rgba[d + 1] = px[s + 1]; rgba[d + 2] = px[s + 2]; rgba[d + 3] = px[s + 3];
    }
  }
  return { w, h, rgba };
}

/** One filtered scanline: out[i] = cur[i] - predictor under filter type t. */
function filterRow(t, cur, prev, bpp, out) {
  const n = cur.length;
  for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    let v;
    if (t === 0) v = cur[i];
    else if (t === 1) v = cur[i] - a;
    else if (t === 2) v = cur[i] - b;
    else if (t === 3) v = cur[i] - ((a + b) >> 1);
    else {
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      v = cur[i] - paeth(a, b, c);
    }
    out[i] = v & 0xff;
  }
}

/** Build the filtered scanlines by a fixed filter, or per-row minsum / entropy / pairs cost. */
function buildFiltered(samples, w, h, bpp, mode) {
  const stride = w * bpp;
  const out = new Uint8Array(h * (stride + 1));
  const trial = Array.from({ length: 5 }, (_, t) => new Uint8Array(stride + 1));
  const hist = new Uint32Array(256);
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < h; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof mode === 'number') {
      out[at] = mode;
      filterRow(mode, cur, prev, bpp, out.subarray(at + 1, at + 1 + stride));
      continue;
    }
    let best = 0, bestCost = Infinity;
    for (let t = 0; t < 5; t++) {
      const row = trial[t];
      row[0] = t;
      const body = row.subarray(1);
      filterRow(t, cur, prev, bpp, body);
      let cost;
      if (mode === 'minsum') {
        let s = 0;
        for (let i = 0; i < stride; i++) {
          const v = body[i];
          s += v < 128 ? v : 256 - v;
        }
        cost = s;
      } else if (mode === 'pairs') {
        stamp++;
        let n = 0;
        for (let i = 1; i < stride; i++) {
          const pair = (body[i - 1] << 8) | body[i];
          if (seen[pair] !== stamp) { seen[pair] = stamp; n++; }
        }
        cost = n;
      } else {
        hist.fill(0);
        for (let i = 0; i < stride; i++) hist[body[i]]++;
        let e = 0;
        for (let i = 0; i < 256; i++) {
          const c = hist[i];
          if (c > 0) e -= c * Math.log2(c);
        }
        cost = e;
      }
      if (cost < bestCost) { bestCost = cost; best = t; }
    }
    out[at] = best;
    filterRow(best, cur, prev, bpp, out.subarray(at + 1, at + 1 + stride));
  }
  return out;
}

/**
 * Per-row filter chosen by real zlib cost against the bytes already written (the
 * reference's brute): each row's five trials are deflated after the preceding 32 KiB
 * of raw data, used as dictionary, and the smallest wins.
 */
function buildBrute(samples, w, h, bpp, context = 32768, level = 4) {
  const stride = w * bpp;
  const out = new Uint8Array(h * (stride + 1));
  const trial = Array.from({ length: 5 }, (_, t) => new Uint8Array(stride + 1));
  for (let y = 0; y < h; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    const before = out.subarray(Math.max(0, at - context), at);
    const opts = before.length === 0
      ? { level, memLevel: 9 }
      : { level, memLevel: 9, dictionary: before };
    let best = 0, bestLen = Infinity;
    for (let t = 0; t < 5; t++) {
      const row = trial[t];
      row[0] = t;
      filterRow(t, cur, prev, bpp, row.subarray(1));
      const n = deflateSync(row, opts).length;
      if (n < bestLen) { bestLen = n; best = t; }
    }
    out[at] = best;
    filterRow(best, cur, prev, bpp, out.subarray(at + 1, at + 1 + stride));
  }
  return out;
}

const L6 = (buf) => deflateSync(buf, { level: 6, memLevel: 9, windowBits: 15 });
const L9 = (buf, strategy, memLevel) =>
  deflateSync(buf, { level: 9, memLevel, windowBits: 15, strategy });

/** RGBA -> sample bytes for colour type ct. */
function samplesFor(rgba, ct, n) {
  const ch = CH[ct];
  if (ct === 6) return rgba;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else if (ct === 2) { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; out[s + 3] = rgba[d + 3]; }
  }
  return out;
}

/** Palette form for an entry ordering; transparent entries go first so tRNS stays short. */
function paletteForm(rgba, n, entries) {
  const plte = new Uint8Array(entries.length * 3);
  const trns = [];
  entries.forEach((c, i) => {
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) trns.push(c.a);
  });
  const index = new Map(entries.map((c, i) => [c.key, i]));
  const indices = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    indices[i] = index.get(((rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3]) >>> 0);
  }
  return { ct: 3, bpp: 1, samples: indices, plte, trns: trns.length ? Uint8Array.from(trns) : null };
}

/**
 * Palette orderings worth screening: by frequency, by luminance, by key (RGBA as a
 * word), and by first appearance in raster order — the last clusters a screenshot's
 * neighbours, which usually shortens the index stream more than frequency does.
 */
function orderings(colours, firstSeen) {
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  const groups = [
    [...colours].sort((x, y) => y.count - x.count || x.key - y.key),
    [...colours].sort((x, y) => lum(x) - lum(y) || x.key - y.key),
    [...colours].sort((x, y) => (firstSeen.get(x.key) ?? 0) - (firstSeen.get(y.key) ?? 0)),
    [...colours].sort((x, y) => x.key - y.key),
  ];
  const out = [];
  const sig = new Set();
  for (const g of groups) {
    const list = g.every((c) => c.a === 255)
      ? g
      : [...g.filter((c) => c.a !== 255).sort((x, y) => x.a - y.a || y.count - x.count || x.key - y.key),
         ...g.filter((c) => c.a === 255)];
    const s = list.map((c) => c.key).join(',');
    if (sig.has(s)) continue;
    sig.add(s);
    out.push(list);
  }
  return out;
}

function encode(rgba, w, h) {
  const n = w * h;
  const counts = new Map();
  const firstSeen = new Map();
  let opaque = true, grey = true, many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    const key = ((rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3]) >>> 0;
    if (!many) {
      const k = counts.get(key);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(key, 1);
      } else counts.set(key, k + 1);
    }
    if (!firstSeen.has(key)) firstSeen.set(key, i);
  }
  const colours = many ? null : [...counts.entries()].map(([key, count]) => ({
    key, count,
    r: (key >>> 24) & 0xff, g: (key >>> 16) & 0xff, b: (key >>> 8) & 0xff, a: key & 0xff,
  }));

  // One fully transparent value that no opaque pixel uses -> tRNS key instead of alpha.
  let keyColour = -1;
  if (!opaque) {
    let ok = true;
    for (let d = 0; d < rgba.length; d += 4) {
      const a = rgba[d + 3];
      if (a === 255) continue;
      if (a !== 0) { ok = false; break; }
      const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
      if (keyColour === -1) keyColour = v;
      else if (keyColour !== v) { ok = false; break; }
    }
    if (ok && keyColour !== -1) {
      for (let d = 0; d < rgba.length; d += 4) {
        if (rgba[d + 3] !== 255) continue;
        const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
        if (v === keyColour) { ok = false; break; }
      }
    }
    if (!ok) keyColour = -1;
  }

  const forms = [];
  if (colours !== null) {
    for (const entries of orderings(colours, firstSeen)) {
      forms.push(paletteForm(rgba, n, entries));
    }
  }
  if (grey) {
    const ct = opaque || keyColour !== -1 ? 0 : 4;
    const trns = keyColour === -1 ? null : Uint8Array.of(0, keyColour & 0xff);
    forms.push({ ct, bpp: CH[ct], samples: samplesFor(rgba, ct, n), plte: null, trns });
  } else {
    const ct = opaque || keyColour !== -1 ? 2 : 6;
    const trns = keyColour === -1 ? null
      : Uint8Array.of(0, (keyColour >>> 16) & 0xff, 0, (keyColour >>> 8) & 0xff, 0, keyColour & 0xff);
    forms.push({ ct, bpp: CH[ct], samples: samplesFor(rgba, ct, n), plte: null, trns });
  }

  const QUICK = [0, 1, 2, 3, 4, 'minsum', 'entropy', 'pairs'];

  // Pass 1: quick screen at level 6; every form's best two go forward.
  const screened = [];
  for (const f of forms) {
    const tried = [];
    for (const mode of QUICK) {
      const buf = buildFiltered(f.samples, w, h, f.bpp, mode);
      tried.push({ mode, buf, size: L6(buf).length });
    }
    tried.sort((a, b) => a.size - b.size);
    for (const t of tried.slice(0, 2)) screened.push({ form: f, buf: t.buf, size: t.size });
  }
  screened.sort((a, b) => a.size - b.size);

  let best = null;
  const consider = (form, buf) => {
    for (const [strategy, memLevel] of [
      [constants.Z_DEFAULT_STRATEGY, 9],
      [constants.Z_FILTERED, 9],
      [constants.Z_DEFAULT_STRATEGY, 8],
      [constants.Z_RLE, 9],
    ]) {
      const z = L9(buf, strategy, memLevel);
      const file = assemble(w, h, form.ct, form.plte, form.trns, new Uint8Array(z));
      if (best === null || file.length < best.length) best = file;
    }
  };

  // Pass 2: level 9 on the quick winners, then the brute per-row rebuild of the best two.
  for (let i = 0; i < screened.length; i++) {
    const c = screened[i];
    if (i < 2) {
      const brute = buildBrute(c.form.samples, w, h, c.form.bpp);
      consider(c.form, brute);
    }
    consider(c.form, c.buf);
  }
  return best;
}

for (const id of readdirSync(I).sort()) {
  const base = join(I, id);
  let bytes;
  try {
    bytes = new Uint8Array(readFileSync(join(base, 'image.png')));
  } catch {
    continue;
  }
  const { w, h, rgba } = decode(bytes);
  const file = encode(rgba, w, h);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), file);
  process.stdout.write(`${id} ${bytes.length} -> ${file.length}\n`);
}
