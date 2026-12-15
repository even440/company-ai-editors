/** Univer 各个插件的 zh-CN 文字合成一份。每种语言单独一个文件、用到才加载（locales/index.ts） */
import { mergeLocales } from '@univerjs/presets';
import l0 from '@univerjs/preset-sheets-core/locales/zh-CN';
import l1 from '@univerjs/preset-sheets-find-replace/locales/zh-CN';
import l2 from '@univerjs/preset-sheets-filter/locales/zh-CN';
import l3 from '@univerjs/preset-sheets-sort/locales/zh-CN';
import l4 from '@univerjs/preset-sheets-data-validation/locales/zh-CN';
import l5 from '@univerjs/preset-sheets-conditional-formatting/locales/zh-CN';
import l6 from '@univerjs/preset-sheets-hyper-link/locales/zh-CN';
import l7 from '@univerjs/preset-sheets-drawing/locales/zh-CN';
import l8 from '@univerjs/preset-sheets-note/locales/zh-CN';
import l9 from '@univerjs/preset-sheets-table/locales/zh-CN';

export default mergeLocales(l0, l1, l2, l3, l4, l5, l6, l7, l8, l9);
