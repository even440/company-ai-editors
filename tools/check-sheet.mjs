/**
 * 表格不碰界面的那部分（clean.ts、resources.ts、xlsx.ts、convert.ts）的自测：重复行、分列猜分隔符、多人合并、Excel 带样式的导出再导入。
 * 这个仓库没有测试框架，直接用 Node 跑 TypeScript 源码（要 Node 22.15 以上：去类型、module.registerHooks）：
 *   node --experimental-strip-types tools/check-sheet.mjs [导出的文件存到哪里]
 * 全部通过时最后一行是「全部通过（N 组）」，有不过的会列出来、退出码是 1。改了这几个文件以后跑一遍；加了功能在这里补一组。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';

// 源码里的相对引用不写扩展名（给 Vite 用的），这里补上 .ts
registerHooks({ resolve(spec, ctx, next) { try { return next(spec, ctx); } catch (e) { if (spec.startsWith('.')) return next(spec + '.ts', ctx); throw e; } } });
const ED = new URL('../apps/editors/src/sheet/', import.meta.url).href;
const C = await import(ED + 'clean.ts'), R = await import(ED + 'resources.ts'), X = await import(ED + 'xlsx.ts'), V = await import(ED + 'convert.ts');
const { default: JSZip } = await import('jszip');
const { merge3 } = await import(new URL('../packages/bridge/src/merge.ts', import.meta.url).href);
let n = 0; const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error('✗', name, '\n ', e.message); process.exitCode = 1; } };
const plain = (x) => JSON.parse(JSON.stringify(x));

/* ---- 数据工具 ---- */
await t('重复行：留第一次出现的，空格不同算一样，标题行不算', () => {
  assert.deepEqual(C.duplicateRows([['客户', '数'], ['甲', '1'], ['乙', '1'], ['甲 ', '1'], ['客户', '数']], [0, 1], true), [3]);
  assert.deepEqual(C.duplicateRows([['甲', '1'], ['甲', '2']], [0], false), [1]);
  assert.deepEqual(C.runsFromBottom([1, 2, 5]), [[5, 5], [1, 2]]);
});
await t('清理空格', () => { assert.equal(C.tidySpaces('  a   b '), 'a b'); });

/* ---- 共享公式 ---- */
await t('公式挪位置：绝对引用、引号里的字、表名、函数名不动', () => {
  const f = X.shiftFormula;
  assert.equal(f('=A1+$B$2+C$3+$D4', 2, 1), '=B3+$B$2+D$3+$D6');
  assert.equal(f('=SUM(A1:B2)&"A1"&LOG10(A1)', 1, 0), '=SUM(A2:B3)&"A1"&LOG10(A2)');
  assert.equal(f("='A1 表'!A1+Sheet1!B2", 0, 1), "='A1 表'!B1+Sheet1!C2");
  assert.equal(f('=SUM(A:A)+SUM(1:1)+SUM($C:D)', 1, 1), '=SUM(B:B)+SUM(2:2)+SUM($C:E)');
  assert.equal(f('=A1', -1, 0), '=#REF!');
});

/* ---- 颜色 ---- */
await t('颜色写法', () => { assert.equal(X.argb('rgb(255,214,214)'), 'FFFFD6D6'); assert.equal(X.argb('#abc'), 'FFAABBCC'); assert.equal(X.argb('rgba(0,0,0,0)'), null); assert.equal(X.argb('随便'), null); });

/* ---- 资源拆开、拼回去、多人合并 ---- */
const area = (a, b, c, d) => ({ startRow: a, startColumn: b, endRow: c, endColumn: d });
const wbOf = (res, cells = {}) => ({ id: 'd', name: 'x', appVersion: '1.0.3', locale: 'zhCN', styles: {}, sheetOrder: ['s1'], sheets: { s1: { id: 's1', name: 'S', cellData: cells } }, resources: res });
const cf = (id) => ({ cfId: id, ranges: [area(0, 0, 3, 0)], stopIfTrue: false, rule: { type: 'highlightCell', subType: 'duplicateValues', style: { bg: { rgb: '#ffd6d6' } } } });
const raw = (name, d) => ({ name, data: JSON.stringify(d) });
await t('拆开再拼回去，内容一样；空的资源不留', () => {
  const d = wbOf([raw(R.CONDITIONAL, { s1: [cf('a')] }), raw('SHEET_RANGE_PROTECTION_PLUGIN', {}), { name: R.NOTE, data: '' }]);
  const u = R.unpackResources(d);
  assert.deepEqual(u.resources.map((r) => r.id), [R.CONDITIONAL]);
  assert.deepEqual(plain(R.unpackResources(u)), plain(u), '拆两次和拆一次一样');
  assert.deepEqual(JSON.parse(R.packResources(u).resources[0].data), { s1: [cf('a')] });
});
await t('两个人同时加条件格式和批注，都留下', () => {
  const base = R.unpackResources(wbOf([raw(R.CONDITIONAL, { s1: [cf('a')] })]));
  const mine = R.unpackResources(wbOf([raw(R.CONDITIONAL, { s1: [cf('a'), cf('b')] })])), theirs = R.unpackResources(wbOf([raw(R.CONDITIONAL, { s1: [cf('c'), cf('a')] }), raw(R.NOTE, { s1: { 1: { 1: { id: 'n', row: 1, col: 1, note: '看这里' } } } })]));
  const m = merge3(base, mine, theirs), out = m?.value ?? m?.content ?? m;
  assert.deepEqual(R.resourceOf(out, R.CONDITIONAL).s1.map((x) => x.cfId).sort(), ['a', 'b', 'c']);
  assert.equal(R.resourceOf(out, R.NOTE).s1[1][1].note, '看这里');
});

/* ---- Excel：导出再导入 ---- */
const styles = {
  head: { bl: 1, bg: { rgb: '#1f4e79' }, cl: { rgb: 'rgb(255,255,255)' }, ht: 2, vt: 2, ff: 'Georgia', fs: 14 },
  wrap: { tb: 3, it: 1, ul: { s: 1 }, st: { s: 1 }, tr: { a: -45 } },
  box: { bd: { t: { s: 1, cl: { rgb: '#ff0000' } }, b: { s: 7, cl: { rgb: '#00aa00' } } } },
  money: { n: { pattern: '"R$"#,##0.00' } }, pct: { n: { pattern: '0.00%' } }, blank: { bg: { rgb: '#ffeeaa' } },
};
const link = { body: { dataStream: '官网\r\n', customRanges: [{ startIndex: 0, endIndex: 1, rangeId: 'k', rangeType: 0, properties: { url: 'https://example.com/?a=1&b=2' } }] } };
const inner = { body: { dataStream: '看第二张\r\n', customRanges: [{ startIndex: 0, endIndex: 3, rangeId: 'k2', rangeType: 0, properties: { url: '#gid=s2&range=B2' } }] } };
const doc = {
  ...wbOf([
    raw(R.CONDITIONAL, { s1: [
      { ...cf('c1'), stopIfTrue: true },
      { cfId: 'c2', ranges: [area(1, 2, 9, 2)], rule: { type: 'highlightCell', subType: 'number', operator: 'between', value: [1, 5], style: { cl: { rgb: '#cc0000' }, bl: 1 } } },
      { cfId: 'c3', ranges: [area(1, 2, 9, 2)], rule: { type: 'colorScale', config: [{ index: 0, color: '#ffffff', value: { type: 'min' } }, { index: 1, color: '#ff0000', value: { type: 'max' } }] } },
      { cfId: 'c4', ranges: [area(1, 3, 9, 3)], rule: { type: 'dataBar', isShowValue: true, config: { min: { type: 'num', value: 0 }, max: { type: 'max' }, isGradient: true, positiveColor: '#638ec6', nativeColor: '#ff0000' } } },
      { cfId: 'c5', ranges: [area(1, 4, 9, 4)], rule: { type: 'iconSet', isShowValue: true, config: [{ iconType: '3Arrows', iconId: '0', operator: 'greaterThanOrEqual', value: { type: 'percent', value: 67 } }, { iconType: '3Arrows', iconId: '1', operator: 'greaterThan', value: { type: 'percent', value: 33 } }, { iconType: '3Arrows', iconId: '2', operator: 'lessThanOrEqual', value: { type: 'percent', value: 33 } }] } },
      { cfId: 'c6', ranges: [area(1, 0, 9, 0)], rule: { type: 'highlightCell', subType: 'text', operator: 'containsText', value: '"急"', style: { bg: { rgb: '#ffff00' } } } },
      { cfId: 'c7', ranges: [area(1, 0, 9, 0)], rule: { type: 'highlightCell', subType: 'formula', value: '=$C2>3', style: { bg: { rgb: '#00ff00' } } } },
      { cfId: 'c8', ranges: [area(1, 0, 9, 0)], rule: { type: 'highlightCell', subType: 'rank', isBottom: true, isPercent: false, value: 3, style: { bg: { rgb: '#00ffff' } } } },
      { cfId: 'c9', ranges: [area(1, 0, 9, 0)], rule: { type: 'highlightCell', subType: 'timePeriod', operator: 'today', style: { bg: { rgb: '#00ffff' } } } },
    ] }),
    raw(R.VALIDATION, { s1: [
      { uid: 'v1', type: 'list', ranges: [area(1, 1, 9, 1)], formula1: '["待办","完成"]', showDropDown: true },
      { uid: 'v2', type: 'list', ranges: [area(1, 5, 9, 5)], formula1: '["a,b","c"]', showDropDown: true },
      { uid: 'v3', type: 'list', ranges: [area(1, 6, 9, 6)], formula1: "='[d]第二张'!A1:A3", showDropDown: true },
      { uid: 'v4', type: 'date', ranges: [area(1, 7, 9, 7)], formula1: '2026-05-01', operator: 'greaterThan', errorStyle: 1, error: '太早了', showErrorMessage: true },
      { uid: 'v5', type: 'whole', ranges: [area(1, 8, 9, 8)], formula1: '1', formula2: '10', operator: 'between' },
      { uid: 'v6', type: 'checkbox', ranges: [area(1, 9, 9, 9)] },
    ] }),
    raw(R.NOTE, { s1: { 2: { 1: { id: 'n1', row: 2, col: 1, note: '第一行\n第二行 <b>&' } } } }),
    raw(R.FILTER, { s1: { ref: area(0, 0, 4, 4), filterColumns: [{ colId: 1, filters: { filters: ['完成'], blank: true } }], cachedFilteredOut: [1, 2] } }),
    raw('SHEET_DEFINED_NAME_PLUGIN', { x: { id: 'x', name: '税率', formulaOrRefString: '第二张!$B$2', localSheetId: 'AllDefaultWorkbook' } }),
  ]),
  styles, sheetOrder: ['s1', 's2'],
};
doc.sheets = {
  s1: {
    id: 's1', name: '第一张', tabColor: '#ff8800', showGridlines: 0, zoomRatio: 0.9, defaultRowHeight: 24, defaultColumnWidth: 88, freeze: { xSplit: 1, ySplit: 1, startRow: 1, startColumn: 1 },
    columnData: { 0: { w: 140 }, 2: { hd: 1 }, 3: { s: 'blank' } }, rowData: { 0: { h: 40, ia: 0 }, 6: { hd: 1 } }, mergeData: [area(5, 0, 5, 2)],
    cellData: {
      0: { 0: { v: '客户 <&>', t: 1, s: 'head' }, 1: { v: '状态', t: 1, s: 'head' }, 2: { v: '数', t: 1, s: 'head' } },
      1: { 0: { v: '甲', t: 1, s: 'wrap' }, 1: { v: '待办', t: 1 }, 2: { v: 3, t: 2, s: 'box' }, 3: { f: '=C2*2', v: 6, t: 2, si: 'k', s: 'money' } },
      2: { 0: { v: '007', t: 4 }, 1: { v: '完成', t: 1 }, 2: { v: 0.25, t: 2, s: 'pct' }, 3: { si: 'k', v: 0.5, t: 2 } },
      3: { 0: { v: 1, t: 3 }, 1: { s: 'blank' }, 2: { v: '官网', t: 1, p: link }, 3: { v: '看第二张', t: 1, p: inner } },
      4: { 0: { v: '红黑', t: 1, p: { body: { dataStream: '红黑\r\n', textRuns: [{ st: 0, ed: 1, ts: { cl: { rgb: '#ff0000' }, bl: 1 } }] } } }, 1: { v: '两\n行', t: 1 }, 2: { f: '=第二张!B2&"x"', v: '0.1x', t: 1 } },
      5: { 0: { v: '合并', t: 1 } },
    },
  },
  s2: { id: 's2', name: '第二张', hidden: 1, cellData: { 0: { 0: { v: 'x', t: 1 } }, 1: { 1: { v: 0.1, t: 2 } } } },
};
const bytes = await X.styledXlsx(R.unpackResources(doc));
if (process.argv[2]) fs.writeFileSync(process.argv[2], bytes);
const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const got = V.fromSheetJS(V.readSpreadsheet(buf), 'd', 'x', await X.readExtras(buf)), g1 = got.sheets['sheet-01'];
const st = (r, c, sh = g1) => { const s = sh.cellData[r]?.[c]?.s; return typeof s === 'string' ? got.styles[s] : s; };
const has = (x, want) => { for (const [k, v] of Object.entries(want)) assert.deepEqual(plain(x?.[k] ?? null), v, k); };

await t('值、类型、公式', () => {
  assert.equal(g1.cellData[0][0].v, '客户 <&>'); assert.equal(g1.cellData[2][0].v, '007'); assert.equal(g1.cellData[3][0].t, 3); assert.equal(g1.cellData[4][1].v, '两\n行');
  assert.equal(g1.cellData[1][3].f, '=C2*2'); assert.equal(g1.cellData[2][3].f, '=C3*2', '共享公式推出来'); assert.equal(g1.cellData[2][3].v, 0.5);
  assert.match(g1.cellData[4][2].f, /第二张'?!B2&"x"/);
});
await t('字体、颜色、对齐、边框、数字格式', () => {
  has(st(0, 0), { bl: 1, bg: { rgb: '#1f4e79' }, cl: { rgb: '#ffffff' }, ht: 2, vt: 2, ff: 'Georgia', fs: 14 });
  has(st(1, 0), { tb: 3, it: 1, ul: { s: 1 }, st: { s: 1 }, tr: { a: -45 } });
  has(st(1, 2), { bd: { t: { s: 1, cl: { rgb: '#ff0000' } }, b: { s: 7, cl: { rgb: '#00aa00' } } } });
  has(st(1, 3), { n: { pattern: '"R$"#,##0.00' }, bg: { rgb: '#ffeeaa' } }); has(st(2, 2), { n: { pattern: '0.00%' } });
  has(st(3, 1), { bg: { rgb: '#ffeeaa' } }); has(got.styles[g1.columnData[3].s], { bg: { rgb: '#ffeeaa' } });
  assert.deepEqual(plain(g1.defaultStyle), { ff: 'Arial', fs: 11 });
});
await t('行高列宽、冻结、网格线、颜色、隐藏', () => {
  assert.equal(g1.rowData[0].h, 40); assert.equal(g1.columnData[0].w, 140); assert.equal(g1.columnData[2].hd, 1); assert.equal(g1.rowData[6].hd, 1);
  assert.deepEqual(plain(g1.freeze), { xSplit: 1, ySplit: 1, startRow: 1, startColumn: 1 }); assert.equal(g1.showGridlines, 0); assert.equal(g1.tabColor, '#ff8800'); assert.equal(g1.zoomRatio, 0.9);
  assert.equal(g1.defaultRowHeight, 24); assert.equal(g1.defaultColumnWidth, 88); assert.equal(got.sheets['sheet-02'].hidden, 1); assert.deepEqual(plain(g1.mergeData), [area(5, 0, 5, 2)]);
});
await t('链接、批注、名称', () => {
  const url = (c) => c.p.body.customRanges[0].properties.url;
  assert.equal(url(g1.cellData[3][2]), 'https://example.com/?a=1&b=2'); assert.equal(url(g1.cellData[3][3]), '#gid=sheet-02&range=B2');
  assert.equal(R.resourceOf(got, R.NOTE)['sheet-01'][2][1].note, '第一行\n第二行 <b>&');
  assert.deepEqual(Object.values(R.resourceOf(got, 'SHEET_DEFINED_NAME_PLUGIN')).map((x) => [x.name, x.formulaOrRefString]), [['税率', '第二张!$B$2']]);
});
await t('一格里几段不同的样子', async () => {
  const ex = await X.readExtras(buf);
  assert.deepEqual(plain(ex.runs('<r><t>前</t></r><r><rPr><b/><sz val="11"/><color rgb="FFFF0000"/><rFont val="Arial"/></rPr><t xml:space="preserve">红 &amp;</t></r>')), [{ st: 1, ed: 4, ts: { bl: 1, cl: { rgb: '#ff0000' } } }]);
});
await t('条件格式', () => {
  const a = R.resourceOf(got, R.CONDITIONAL)['sheet-01'].map((x) => x.rule);
  assert.deepEqual(a.map((x) => x.subType ?? x.type), ['duplicateValues', 'number', 'colorScale', 'dataBar', 'iconSet', 'text', 'formula', 'rank', 'timePeriod']);
  assert.deepEqual(a[0].style, { bg: { rgb: '#ffd6d6' } }); assert.deepEqual(a[1].value, [1, 5]); assert.deepEqual(a[1].style, { bl: 1, cl: { rgb: '#cc0000' } });
  assert.deepEqual(a[2].config.map((x) => [x.color, x.value.type]), [['#ffffff', 'min'], ['#ff0000', 'max']]); assert.deepEqual(a[3].config.min, { type: 'num', value: 0 });
  assert.deepEqual(a[4].config.map((x) => [x.iconId, x.operator]), [['0', 'greaterThanOrEqual'], ['1', 'greaterThan'], ['2', 'lessThanOrEqual']]);
  assert.deepEqual([a[5].operator, a[5].value], ['containsText', '"急"']); assert.equal(a[6].value, '=$C2>3'); assert.deepEqual([a[7].isBottom, a[7].value], [true, 3]);
});
await t('下拉列表和数据验证', () => {
  const a = R.resourceOf(got, R.VALIDATION)['sheet-01'];
  assert.deepEqual(a.map((x) => x.type), ['list', 'list', 'list', 'date', 'whole', 'list']);
  assert.equal(a[0].formula1, '["待办","完成"]'); assert.equal(a[0].showDropDown, true); assert.equal(a[1].formula1, "='_options'!$A$1:$A$2"); assert.equal(a[2].formula1, "='第二张'!A1:A3");
  assert.deepEqual([a[3].formula1, a[3].operator, a[3].error], ['2026-05-01', 'greaterThan', '太早了']); assert.deepEqual([a[4].formula1, a[4].formula2], ['1', '10']); assert.equal(a[5].formula1, '["TRUE","FALSE"]');
  assert.deepEqual(plain(got.sheets['sheet-03'].cellData[0][0].v), 'a,b'); assert.equal(got.sheets['sheet-03'].hidden, 1);
});
await t('筛选：条件、筛掉的行', () => { assert.deepEqual(plain(R.resourceOf(got, R.FILTER)['sheet-01']), { ref: area(0, 0, 4, 4), filterColumns: [{ colId: 1, filters: { blank: true, filters: ['完成'] } }], cachedFilteredOut: [1, 2] }); });
await t('主题色、深浅、老编号颜色（Excel 自己存的文件多半是这种写法）', async () => {
  const zip = await JSZip.loadAsync(bytes), st0 = await zip.file('xl/styles.xml').async('string');
  zip.file('xl/styles.xml', st0.replace('<fgColor rgb="FF1F4E79"/>', '<fgColor theme="4" tint="0.79998168889431442"/>').replace('<color rgb="FFFFFFFF"/>', '<color theme="0" tint="-0.5"/>').replace('<fgColor rgb="FFFFEEAA"/>', '<fgColor indexed="13"/>'));
  const b = await zip.generateAsync({ type: 'arraybuffer' }), x = V.fromSheetJS(V.readSpreadsheet(b), 'd', 'x', await X.readExtras(b)), c = x.sheets['sheet-01'].cellData, s = (k) => x.styles[k.s];
  assert.match(s(c[0][0]).bg.rgb, /^#dce6f[12]$/); assert.equal(s(c[0][0]).cl.rgb, '#808080'); assert.equal(s(c[3][1]).bg.rgb, '#ffff00');
});
await t('csv、不是表格的文件不读样式', async () => { assert.equal(await X.readExtras(new TextEncoder().encode('a,b').buffer), null); });
await t('空表格也能导出', async () => { const b = await X.styledXlsx(V.emptyWorkbook('e', 'e')); assert.ok(b.length > 1000); });
await t('十万格不卡', async () => {
  const cellData = {}; for (let r = 0; r < 10_000; r++) { cellData[r] = {}; for (let c = 0; c < 10; c++) cellData[r][c] = { v: r * c, t: 2, s: c % 2 ? 'money' : 'box' }; }
  const a = performance.now(), b = await X.styledXlsx({ ...wbOf([], cellData), styles }), m = performance.now(); await X.readExtras(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  console.log(`  导出 ${Math.round(m - a)} 毫秒，读样式 ${Math.round(performance.now() - m)} 毫秒，${Math.round(b.length / 1024)} KB`);
  assert.ok(performance.now() - a < 15_000);
});
if (!process.exitCode) console.log(`全部通过（${n} 组）`);
