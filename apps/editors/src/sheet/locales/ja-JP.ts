/** Univer 各个插件的 ja-JP 文字合成一份。每种语言单独一个文件、用到才加载（locales/index.ts） */
import { mergeLocales } from '@univerjs/presets';
import l0 from '@univerjs/preset-sheets-core/locales/ja-JP';
import l1 from '@univerjs/preset-sheets-find-replace/locales/ja-JP';
import l2 from '@univerjs/preset-sheets-filter/locales/ja-JP';
import l3 from '@univerjs/preset-sheets-sort/locales/ja-JP';
import l4 from '@univerjs/preset-sheets-data-validation/locales/ja-JP';
import l5 from '@univerjs/preset-sheets-conditional-formatting/locales/ja-JP';
import l6 from '@univerjs/preset-sheets-hyper-link/locales/ja-JP';
import l7 from '@univerjs/preset-sheets-drawing/locales/ja-JP';
import l8 from '@univerjs/preset-sheets-note/locales/ja-JP';
import l9 from '@univerjs/preset-sheets-table/locales/ja-JP';

export default mergeLocales(l0, l1, l2, l3, l4, l5, l6, l7, l8, l9);
