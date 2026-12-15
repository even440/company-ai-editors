import '../src/shell/base.css';
import '../src/shell/shell.css';
import '@univerjs/preset-sheets-core/lib/index.css';
import '@univerjs/preset-sheets-find-replace/lib/index.css';
import '@univerjs/preset-sheets-filter/lib/index.css';
import '@univerjs/preset-sheets-sort/lib/index.css';
import '@univerjs/preset-sheets-data-validation/lib/index.css';
import '@univerjs/preset-sheets-conditional-formatting/lib/index.css';
import '@univerjs/preset-sheets-hyper-link/lib/index.css';
import '@univerjs/preset-sheets-drawing/lib/index.css';
import '@univerjs/preset-sheets-note/lib/index.css';
import '@univerjs/preset-sheets-table/lib/index.css';
import '../src/sheet/sheet.css';
import { mount } from '../src/shell/session';
import { loadLocale } from '../src/sheet/locales';
import { SheetEditor } from '../src/sheet/SheetEditor';

// 先取好界面语言的文字：Univer 建实例时就要
void loadLocale().then((locale) => mount((s) => <SheetEditor session={s} locale={locale} />, { comments: true }));
