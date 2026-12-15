/** Univer 各个插件的 ko-KR 文字合成一份。每种语言单独一个文件、用到才加载（locales/index.ts） */
import { mergeLocales } from '@univerjs/presets';
import l0 from '@univerjs/preset-sheets-core/locales/ko-KR';
import l1 from '@univerjs/preset-sheets-find-replace/locales/ko-KR';
import l2 from '@univerjs/preset-sheets-filter/locales/ko-KR';
import l3 from '@univerjs/preset-sheets-sort/locales/ko-KR';
import l4 from '@univerjs/preset-sheets-data-validation/locales/ko-KR';
import l5 from '@univerjs/preset-sheets-conditional-formatting/locales/ko-KR';
import l6 from '@univerjs/preset-sheets-hyper-link/locales/ko-KR';
import l7 from '@univerjs/preset-sheets-drawing/locales/ko-KR';
import l8 from '@univerjs/preset-sheets-note/locales/ko-KR';
import l9 from '@univerjs/preset-sheets-table/locales/ko-KR';

export default mergeLocales(l0, l1, l2, l3, l4, l5, l6, l7, l8, l9);
