/**
 * 读 xlsx 里那几份小 XML（样式表、主题、工作表里除了格子以外的部分）用的最小解析器。
 * 不用 DOMParser：自测（tools/check-sheet.mjs）在 Node 里跑，没有它。名字去掉命名空间前缀（x14:dataValidation → dataValidation）。
 */
export interface El { n: string; a: Record<string, string>; c: El[]; t: string }

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unesc = (s: string) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, h, d, n) => {
  if (n) return NAMED[n] ?? m;
  const code = parseInt(h ?? d, h ? 16 : 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});
/** 控制字符在 XML 里不合法，Excel 会说文件坏了：去掉 */
// eslint-disable-next-line no-control-regex
export const esc = (s: unknown) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function attrs(src: string): Record<string, string> {
  const a: Record<string, string> = {};
  for (const m of src.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[m[1]!.replace(/^.*:/, '')] = unesc(m[2] ?? m[3] ?? '');
  return a;
}

export function parseXml(src: string): El {
  const root: El = { n: '', a: {}, c: [], t: '' }, stack = [root];
  for (const m of src.matchAll(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1]!;
    if (m[1] !== undefined) top.t += m[1];
    else if (m[6] !== undefined) top.t += unesc(m[6]);
    else if (m[3]) {
      if (m[2]) { if (stack.length > 1) stack.pop(); continue; }
      const el: El = { n: m[3].replace(/^.*:/, ''), a: attrs(m[4] ?? ''), c: [], t: '' };
      top.c.push(el);
      if (!m[5]) stack.push(el);
    }
  }
  return root;
}
export const kid = (e: El | undefined, n: string) => e?.c.find((x) => x.n === n);
export const kids = (e: El | undefined, n: string) => e?.c.filter((x) => x.n === n) ?? [];
/** 往下不管几层，找出所有叫这个名字的 */
export function all(e: El | undefined, n: string, out: El[] = []): El[] { for (const x of e?.c ?? []) { if (x.n === n) out.push(x); else all(x, n, out); } return out; }
