// Minimal .xlsx reader/writer (no libraries). Works in browsers (APK/Chrome) and Node 18+.
(function (root) {
  const enc = s => new TextEncoder().encode(s), dec = b => new TextDecoder().decode(b);
  const T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc = b => { let c = ~0; for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const cat = a => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
  const xe = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const xu = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
  function zip(files) {
    const parts = [], cd = []; let off = 0;
    for (const f of files) {
      const n = enc(f.name), c = crc(f.data), L = f.data.length, h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(12, 0x21, true); h.setUint32(14, c, true); h.setUint32(18, L, true); h.setUint32(22, L, true); h.setUint16(26, n.length, true);
      parts.push(new Uint8Array(h.buffer), n, f.data);
      const d = new DataView(new ArrayBuffer(46));
      d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x0800, true); d.setUint16(14, 0x21, true); d.setUint32(16, c, true); d.setUint32(20, L, true); d.setUint32(24, L, true); d.setUint16(28, n.length, true); d.setUint32(42, off, true);
      cd.push(new Uint8Array(d.buffer), n); off += 30 + n.length + L;
    }
    const cs = cd.reduce((s, x) => s + x.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cs, true); e.setUint32(16, off, true);
    return cat([...parts, ...cd, new Uint8Array(e.buffer)]);
  }
  const col = i => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  const safe = v => typeof v === 'string' && /^[=+\-@\t\r]/.test(v) && !/^[+-]?\d+(\.\d+)?$/.test(v) ? "'" + v : v; // CSV/Excel formula-injection guard
  // sheets: [{name, rows:[[..],..]}]
  function makeXlsx(sheets) {
    const sx = sheets.map(sh => {
      const w = Math.max(...sh.rows.map(r => r.length), 1);
      const rows = sh.rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => v === null || v === undefined || v === '' ? '' : typeof v === 'number' && isFinite(v) ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t xml:space="preserve">${xe(safe(String(v)))}</t></is></c>`).join('')}</row>`).join('');
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="${w}" width="22" customWidth="1"/></cols><sheetData>${rows}</sheetData></worksheet>`;
    });
    const nm = sheets.map((s, i) => xe((s.name || 'Sheet' + (i + 1)).replace(/[\\/?*\[\]:]/g, ' ').slice(0, 31)));
    const files = [
      ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${nm.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
      ...sx.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
    ];
    return zip(files.map(([name, s]) => ({ name, data: enc(s) })));
  }
  const inflate = async d => new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  async function readXlsx(buf) {
    const u = new Uint8Array(buf), dv = new DataView(u.buffer, u.byteOffset, u.byteLength); let e = u.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--; if (e < 0) throw new Error('Not an .xlsx file');
    const count = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const ent = {};
    for (let i = 0; i < count; i++) { const m = dv.getUint16(p + 10, true), cs = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true), name = dec(u.subarray(p + 46, p + 46 + nl)); ent[name] = { m, cs, lo }; p += 46 + nl + el + cl; }
    const get = async n => { const x = ent[n]; if (!x) return null; const s = x.lo + 30 + dv.getUint16(x.lo + 26, true) + dv.getUint16(x.lo + 28, true), d = u.subarray(s, s + x.cs); return dec(x.m === 0 ? d : await inflate(d)); };
    const shared = []; const ss = await get('xl/sharedStrings.xml');
    if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(xu([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
    const sheetName = Object.keys(ent).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0]) - parseInt(b.match(/\d+/)[0]))[0];
    const xml = sheetName && await get(sheetName); if (!xml) throw new Error('No worksheet found');
    const rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const r = [];
      for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /r="([A-Z]+)\d+"/.exec(cm[1]); if (!ref) continue; let ci = 0; for (const ch of ref[1]) ci = ci * 26 + ch.charCodeAt(0) - 64; ci--;
        const t = (/t="(\w+)"/.exec(cm[1]) || [])[1], body = cm[2] || '', v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
        r[ci] = t === 's' ? shared[+v] : t === 'inlineStr' ? xu([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')) : v === undefined ? '' : xu(v);
      }
      for (let i = 0; i < r.length; i++) if (r[i] === undefined) r[i] = '';
      rows.push(r);
    }
    return rows;
  }
  // CSV (UTF-8 BOM, auto delimiter) <-> rows
  function parseCsv(text) {
    text = text.replace(/^\uFEFF/, ''); const first = text.split(/\r?\n/)[0] || '', d = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
    const rows = []; let r = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) { const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true; else if (c === d) { r.push(f); f = ''; } else if (c === '\n') { r.push(f.replace(/\r$/, '')); rows.push(r); r = []; f = ''; } else f += c; }
    if (f !== '' || r.length) { r.push(f.replace(/\r$/, '')); rows.push(r); } return rows.filter(x => x.some(v => String(v).trim() !== ''));
  }
  const toCsv = rows => '\uFEFF' + rows.map(r => r.map(v => { v = safe(v === null || v === undefined ? '' : v); v = String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(',')).join('\r\n');
  const toObjects = rows => { const h = (rows[0] || []).map(x => String(x).trim()); return rows.slice(1).map(r => Object.fromEntries(h.map((k, i) => [k, r[i] === undefined ? '' : r[i]]).filter(x => x[0]))); };
  const api = { makeXlsx, readXlsx, parseCsv, toCsv, toObjects, safe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.XL = api;
})(typeof window !== 'undefined' ? window : globalThis);
