/**
 * 「数据」里几个工具的算法：删除重复项、清理空格、分列用什么分隔符。不碰 Univer 也不碰界面，tools/check-sheet.mjs 直接测。
 */

/**
 * 重复的行（留第一次出现的）：rows 是选区每行的显示文字，cols 是拿来比的列（选区里第几列），header 为真时第一行不比。
 * 整行都空的不算重复（选区拖大了、带进来几行空的，不该被当成重复删掉）。比的时候不管大小写、首尾空格，和 Excel、Lark 一样。
 */
export function duplicateRows(rows: string[][], cols: number[], header: boolean): number[] {
  const seen = new Set<string>(), out: number[] = [];
  for (let i = header ? 1 : 0; i < rows.length; i++) {
    const row = rows[i] ?? [];
    if (row.every((x) => !String(x ?? '').trim())) continue;
    const key = JSON.stringify(cols.map((c) => String(row[c] ?? '').trim().toLowerCase()));
    if (seen.has(key)) out.push(i); else seen.add(key);
  }
  return out;
}

/** 连着的行号并成一段一段，从下往上排：从下往上删，前面的行号不会变 */
export function runsFromBottom(rows: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const r of [...rows].sort((a, b) => b - a)) {
    const last = out[out.length - 1];
    if (last && last[0] === r + 1) last[0] = r; else out.push([r, r]);
  }
  return out;
}

/** 清理空格：去掉首尾的，中间连着几个的并成一个（和 Excel 的 TRIM 一样）；换行留着。不间断空格、全角空格都算空格 */
export const tidySpaces = (s: string): string => s.split('\n').map((l) => l.replace(/[\s 　]+/g, ' ').trim()).join('\n');

/** 猜第一行是不是表头：第一行每格都是文字，下面有数字。猜错了在弹窗里能改 */
export function looksLikeHeader(rows: string[][]): boolean {
  const num = (x: string) => x !== '' && Number.isFinite(Number(x.replace(/[,%￥¥$\s]/g, '')));
  const first = rows[0] ?? [];
  return rows.length > 1 && first.every((x) => x.trim() !== '' && !num(x)) && rows.slice(1).some((r) => r.some((x) => num(x ?? '')));
}

/** 猜分隔符：哪一种出现在最多的格子里（没有一种出现过时用逗号）。编号和 Univer 的 SplitDelimiterEnum 一样 */
export const DELIMITERS: [number, string][] = [[2, ','], [4, ';'], [8, ' '], [1, '\t']];
export function guessDelimiter(cells: string[]): number {
  let best = 2, most = 0;
  for (const [id, ch] of DELIMITERS) { const n = cells.filter((x) => x.trim().includes(ch)).length; if (n > most) { most = n; best = id; } }
  return best;
}
