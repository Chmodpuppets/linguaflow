/**
 * 内置歌曲包——日语学习曲目，零 AI、零 Key、离线可用。
 *
 * 《あなたと私の絶対ルール》（你和我的绝对规则，Chickwarp, 2020）里最常用的
 * 15 条「恋爱规则」短句。只收这 15 句（不收副歌反复段和英文桥段），
 * 因为打字练习要的是「一句一句能记住并用出来」的表达，不是整首歌词。
 *
 * 中文译文按 Mike 提供的版本。时间轴取自原曲 LRC（笑匠音乐歌词库
 * https://xiaojiangclub.com/lyrics/1928261226.html），仅作学习用途。
 * romaji 由 utils/kanaToRomaji.ts + 本文件的汉字读音表在本地生成，不发请求。
 *
 * 设计约定（和 data/studyBooks/* 的内置内容一致）：
 *  - 稳定 id（BUILTIN_SONG_ID），seed 时按 id 幂等
 *  - 版本信号 TOTAL_LINES 变化 → 重建，避免歌词更新后用户卡在旧版
 *  - createdAt 用固定小值，避免内置包永远排在用户自建包前面
 */
import { Language, SongLine, SongPack } from '../types';
import { kanaToRomaji } from '../utils/kanaToRomaji';

export const BUILTIN_SONG_ID = 'builtin-ja-anata-to-watashi';

type SeedLine = { t: number; ja: string; zh: string };

/** 15 条规则短句，日文原文以用户提供的为准 */
const RAW: SeedLine[] = [
  { t: 20.83, ja: '1分おきにLINEして', zh: '每隔一分钟给我发一次消息' },
  { t: 22.45, ja: '行ってきますのチュー絶対', zh: '出门前必须亲一下' },
  { t: 24.13, ja: '女友達？No,no,no', zh: '女性朋友？不行不行不行' },
  { t: 25.79, ja: '脳内は私でいっぱい', zh: '脑子里必须全是我' },
  { t: 27.43, ja: 'ひとりぼっちにしないでね、したら私呪うから', zh: '别把我一个人丢下，不然我会诅咒你' },
  { t: 60.57, ja: '一日1000回ハグをして', zh: '一天要抱我一千次' },
  { t: 62.09, ja: '不味い手料理も残さず食べて', zh: '我做得难吃也要全部吃完' },
  { t: 63.8, ja: 'お風呂は毎晩一緒だよ', zh: '每晚一起洗澡' },
  { t: 65.48, ja: '他との予定はぜーんぶキャンセル', zh: '和其他人的安排全部取消' },
  { t: 67.08, ja: '他の子、絶対見ないでね', zh: '绝对不许看别的女生' },
  { t: 86.97, ja: '私服は、ぜーんぶペアルック', zh: '私服全部穿情侣装' },
  { t: 88.59, ja: '随時、スマホの抜き打ちチェック', zh: '随时突击查手机' },
  { t: 90.3, ja: '元カノ話は、禁句', zh: '不许提前女友' },
  { t: 93.66, ja: 'おでかけ一生禁止', zh: '一辈子不许出门（你是我的东西）' },
  { t: 96.87, ja: '来世もずーっと一緒だよ', zh: '下辈子也要一直在一起' },
];

/** 版本信号：歌词行数/内容变了就重建内置包 */
export const BUILTIN_SONG_TOTAL_LINES = RAW.length;

/**
 * 这 15 句里的汉字读音（歌词语境）。kanaToRomaji 只转假名、汉字原样透传，
 * A1 学习者看「anata私」等于没注音。按长词 → 单字的顺序补一层假名。
 * 长词必须排在单字前面：『一緒』要先变『いっしょ』，否则会被『一』拆成『いちしょ』。
 */
const KANJI_READINGS: Array<[string, string]> = [
  // 长词优先
  ['女友達', 'おんなともだち'], ['脳内', 'のうない'], ['手料理', 'てりょうり'],
  ['予定', 'よてい'], ['私服', 'しふく'], ['抜き打ち', 'ぬきうち'],
  ['元カノ', 'もとかの'], ['禁句', 'きんく'], ['来世', 'らいせ'], ['一日', 'いちにち'],
  ['毎晩', 'まいばん'], ['一生', 'いっしょう'], ['残さず', 'のこさず'],
  ['不味い', 'まずい'], ['お風呂', 'おふろ'], ['一緒', 'いっしょ'], ['禁止', 'きんし'],
  ['絶対', 'ぜったい'],
  // 单字兜底
  ['私', 'わたし'], ['分', 'ふん'], ['行', 'い'], ['女', 'おんな'], ['友', 'とも'],
  ['達', 'たち'], ['脳', 'のう'], ['内', 'ない'], ['一', 'いち'], ['日', 'にち'],
  ['回', 'かい'], ['手', 'て'], ['料', 'りょう'], ['理', 'り'], ['残', 'のこ'],
  ['食', 'た'], ['毎', 'まい'], ['晩', 'ばん'], ['緒', 'しょ'], ['他', 'た'],
  ['予', 'よ'], ['定', 'てい'], ['子', 'こ'], ['見', 'み'], ['服', 'ふく'],
  ['随', 'ずい'], ['時', 'じ'], ['抜', 'ぬ'], ['打', 'う'], ['元', 'もと'],
  ['話', 'はなし'], ['禁', 'きん'], ['句', 'く'], ['呪', 'のろ'], ['風', 'ふう'],
  ['呂', 'りょ'], ['止', 'と'], ['来', 'らい'], ['世', 'せ'],
];

const withKanaReading = (text: string): string => {
  let s = text;
  for (const [kanji, kana] of KANJI_READINGS) s = s.split(kanji).join(kana);
  return kanaToRomaji(s);
};

export const buildBuiltInSongPack = (): SongPack => {
  const lines: SongLine[] = RAW.map((r, i) => ({
    id: `${BUILTIN_SONG_ID}-${i}`,
    time: r.t,
    text: r.ja,
    translation: r.zh,
    romaji: withKanaReading(r.ja),
  }));
  return {
    id: BUILTIN_SONG_ID,
    title: 'あなたと私の絶対ルール',
    artist: 'Chickwarp',
    language: Language.Japanese,
    lines,
    source: 'lrc',
    createdAt: 1700000000000,
  };
};

/**
 * 拼成 TypingView 的练习内容。
 *
 * 正文用 \n 逐句换行，**绝不能用空格连接**：打字视图把空格也算一个待输入字符，
 * 日语输入法下按空格是在确认候选词，光标会卡死在句间空格上（实测）。
 * TypingView 的 tokenizeText 把 \n 当软换行（<br>），不计入 inputValue 索引，
 * 所以既能一句一行显示，又不需要用户打任何空格。
 *
 * 译文仍是一段（底部「译文」开关用）；注音改为**逐行**（\n 连接）——
 * 15 句罗马音挤成一段在顶部，和正文对不上号（用户反馈「一大段看着很乱」）。
 * TypingView.splitLineGuides 约定：注音行数 === 正文行数时，注音贴到对应行的正上方。
 */
export const buildSongTypingContent = (pack: SongPack): { text: string; title: string; notes: string } => {
  const text = pack.lines.map((l) => l.text).join('\n');
  const translation = pack.lines.map((l) => l.translation || '').join('　');
  const phonetic = pack.lines.map((l) => l.romaji || '').join('\n');
  return {
    text,
    title: `歌曲跟打 · ${pack.title}`,
    notes: `[Translation]\n${translation}\n[Phonetic Guide]\n${phonetic}`,
  };
};
