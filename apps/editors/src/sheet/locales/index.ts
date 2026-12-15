/**
 * 表格界面的语言：跟着宿主的界面语言（地址参数 ui，shell/i18n.ts 的 lang）。Univer 自带这几种语言的全部文字（工具栏、右键菜单、函数说明），
 * 原来写死中文，巴西同事用葡语界面时整个表格还是中文。只加载用到的那一种。
 */
import { LocaleType } from '@univerjs/presets';
import { lang } from '../../shell/i18n';

type Dict = Awaited<(typeof import('./zh-CN'))>['default'];
const LOADERS: Record<typeof lang, [LocaleType, () => Promise<{ default: Dict }>]> = {
  'zh-CN': [LocaleType.ZH_CN, () => import('./zh-CN')],
  en: [LocaleType.EN_US, () => import('./en-US')],
  'pt-BR': [LocaleType.PT_BR, () => import('./pt-BR')],
  ja: [LocaleType.JA_JP, () => import('./ja-JP')],
  ko: [LocaleType.KO_KR, () => import('./ko-KR')],
};

export interface SheetLocale { type: LocaleType; dict: Dict }

export async function loadLocale(): Promise<SheetLocale> {
  const [type, load] = LOADERS[lang];
  return { type, dict: (await load()).default };
}
