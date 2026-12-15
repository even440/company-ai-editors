/**
 * 表格装哪些 Univer 插件（用户 2026-12-15：「我们的文档功能缺失严重，请参考 lark 补充完善」「先优化表格」）。
 * 都是 Univer 开源版里的官方插件（Apache-2.0，和核心同一个版本，升级时要一起升）：
 * 查找替换、筛选、排序、数据验证（下拉列表、复选框、日期）、条件格式、链接、图片、备注、表格样式。
 * 图表、数据透视表、迷你图不在开源版里。
 */
import { IImageIoService, type IPreset } from '@univerjs/presets';
import { UniverSheetsCorePreset, type MenuConfig } from '@univerjs/preset-sheets-core';
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting';
import { UniverSheetsDataValidationPreset } from '@univerjs/preset-sheets-data-validation';
import { UniverSheetsDrawingPreset } from '@univerjs/preset-sheets-drawing';
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter';
import { UniverSheetsFindReplacePreset } from '@univerjs/preset-sheets-find-replace';
import { UniverSheetsHyperLinkPreset } from '@univerjs/preset-sheets-hyper-link';
import { UniverSheetsNotePreset } from '@univerjs/preset-sheets-note';
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort';
import { UniverSheetsTablePreset } from '@univerjs/preset-sheets-table';
import type { ImageStore } from './images';

/**
 * 工具栏用两排、带字的样式（Univer 的 grid）：原来一排全是没有字的图标，合并单元格明明在上面，人找不到（用户 2026-12-10），Lark 也是图标带字。
 * 「插入」「数据」「视图」项目少、地方够，每一项都写上字；「开始」里加粗、对齐这些看图就懂的不写。位置是组里的第几行、第几列，从 1 起。
 */
const big = (column: number) => ({ gridLayout: { row: 1, column, rowSpan: 2, showLabel: true } });
const small = (row: number, column: number) => ({ gridLayout: { row, column, showLabel: true } });
const MENU: MenuConfig = {
  'data-validation.command.insert-quick-rule': big(1), 'sheet.menu.quick-dropdown': big(2), 'sheet.menu.quick-date': big(3),
  'sheet.command.add-data-bar-conditional-rule': big(4), 'sheet.command.add-icon-set-conditional-rule': big(5),
  'sheet.command.smart-toggle-filter': big(1), 'sheet.menu.sheets-sort': big(2), 'sheet.operation.open-table-selector': big(3), 'ui.operation.open-find-dialog': big(4),
  'sheet.command.toggle-gridlines': small(1, 2),
};

export function sheetPresets(container: HTMLElement, images: ImageStore): IPreset[] {
  const drawing = UniverSheetsDrawingPreset();
  // 图片插件自己的存图服务把图片按 base64 写进内容里，几张照片内容就有几十 MB；换成传给宿主、内容里只记编号（images.ts）
  for (const p of drawing.plugins) if (Array.isArray(p) && p[1] && 'override' in p[1]) p[1] = { ...p[1], override: [[IImageIoService, { useValue: images }]] };
  return [
    UniverSheetsCorePreset({ container, ribbonType: 'grid', menu: MENU }),
    UniverSheetsFindReplacePreset(), UniverSheetsFilterPreset(), UniverSheetsSortPreset(), UniverSheetsDataValidationPreset(), UniverSheetsConditionalFormattingPreset(),
    UniverSheetsHyperLinkPreset(), drawing, UniverSheetsNotePreset(), UniverSheetsTablePreset(),
  ];
}
