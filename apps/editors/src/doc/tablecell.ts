/**
 * 表格格子的底色和垂直对齐（用户 2026-12-10 拿 Lark 文档里的表格对比：「TF Work 里没有 LARK 表格的这些基本功能」——底色、合并、对齐）。
 * 两个属性挂在 tableCell / tableHeader 上：background 是 #RRGGBB，valign 是 middle / bottom（靠上是默认，不存）。
 * 页面上是格子的 background-color、vertical-align，另带 data-bg / data-valign 给样式用（深色主题下有底色的格子里字换成深色，doc.css）。
 * 合并 / 拆分、上下左右插入行列用的是表格扩展自带的命令和 colspan / rowspan，结构没变。
 * 平台 src/features/docs/schema.ts 也有同样的两个属性（协同转换、清洗内容时才不丢）；只加了属性，不用加 COLLAB_V（见 DocEditor.tsx）。
 * 粘贴进来的底色和文字底纹一个规矩（textstyle.ts 的 keepBg）：偏浅的彩色才留，白底、深色底不要——深色底上的白字留不下，留了底色字就看不见了。
 */
import { Extension } from '@tiptap/core';
import { keepBg } from './textstyle';

export const CELL_TYPES = ['tableCell', 'tableHeader'] as const;
export const VALIGNS = ['top', 'middle', 'bottom'] as const;
export type VAlign = (typeof VALIGNS)[number];

/** 存下来的底色：只认 #RRGGBB */
export const cellBgOf = (v: unknown): string | null => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : null);
/** 存下来的垂直对齐：靠上就是没有 */
export const valignOf = (v: unknown): 'middle' | 'bottom' | null => (v === 'middle' || v === 'bottom' ? v : null);

export const CellStyle = Extension.create({
  name: 'cellStyle',
  addGlobalAttributes() {
    return [{
      types: [...CELL_TYPES],
      attributes: {
        background: {
          default: null,
          parseHTML: (el: HTMLElement) => cellBgOf(el.getAttribute('data-bg')) ?? keepBg(el.style.backgroundColor || el.getAttribute('bgcolor') || ''),
          renderHTML: (a: Record<string, unknown>) => { const v = cellBgOf(a.background); return v ? { style: `background-color: ${v}`, 'data-bg': v } : {}; },
        },
        valign: {
          default: null,
          parseHTML: (el: HTMLElement) => valignOf(el.getAttribute('data-valign') ?? (el.style.verticalAlign || el.getAttribute('valign'))),
          renderHTML: (a: Record<string, unknown>) => { const v = valignOf(a.valign); return v ? { style: `vertical-align: ${v}`, 'data-valign': v } : {}; },
        },
      },
    }];
  },
});
