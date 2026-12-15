/** Univer 各个插件的 pt-BR 文字合成一份。每种语言单独一个文件、用到才加载（locales/index.ts） */
import { mergeLocales } from '@univerjs/presets';
import l0 from '@univerjs/preset-sheets-core/locales/pt-BR';
import l1 from '@univerjs/preset-sheets-find-replace/locales/pt-BR';
import l2 from '@univerjs/preset-sheets-filter/locales/pt-BR';
import l3 from '@univerjs/preset-sheets-sort/locales/pt-BR';
import l4 from '@univerjs/preset-sheets-data-validation/locales/pt-BR';
import l5 from '@univerjs/preset-sheets-conditional-formatting/locales/pt-BR';
import l6 from '@univerjs/preset-sheets-hyper-link/locales/pt-BR';
import l7 from '@univerjs/preset-sheets-drawing/locales/pt-BR';
import l8 from '@univerjs/preset-sheets-note/locales/pt-BR';
import l9 from '@univerjs/preset-sheets-table/locales/pt-BR';

export default mergeLocales(l0, l1, l2, l3, l4, l5, l6, l7, l8, l9);
