/**
 * 内置歌曲包——日语学习曲目，零 AI、零 Key、离线可用。
 *
 * 《あなたと私の絶対ルール》（你和我的绝对规则，Chickwarp, 2020）里最常用的
 * 15 条「恋爱规则」短句。只收这 15 句（不收副歌反复段和英文桥段），
 * 因为打字练习要的是「一句一句能记住并用出来」的表达，不是整首歌词。
 *
 * 中文译文按 Mike 提供的版本。时间轴取自原曲 LRC（笑匠音乐歌词库
 * https://xiaojiangclub.com/lyrics/1928261226.html），仅作学习用途。
 *
 * **罗马音是人工校定的，不再机器生成**（2026-11-27）：kanaToRomaji 不认汉字读音，
 * 套一张读音表硬转出来的是「ta no ko（他の子）」「ishsho（一緒）」这种硬错，
 * 还没有词间隔。15 句手写一遍比修算法可靠。写法：ヘボン式 + 词间隔，
 * 长音按键盘输入写 ou / uu（这是打字提示，不是教科书标音），助词按实际发音
 * （は→wa、を→o）。
 *
 * 设计约定（和 data/studyBooks/* 的内置内容一致）：
 *  - 稳定 id（BUILTIN_SONG_ID），seed 时按 id 幂等
 *  - 版本信号 = 内容指纹 songPackFingerprint：**任何一行改了都会重建**。
 *    之前用「行数」当版本信号，改歌词但行数不变 → 用户浏览器里的旧包永远不换，
 *    带空格的旧歌词一直读到（2026-11-27 事故，别再退回按行数判断）
 *  - createdAt 用固定小值，避免内置包永远排在用户自建包前面
 */
import { Language, SongLine, SongPack } from '../types';

export const BUILTIN_SONG_ID = 'builtin-ja-anata-to-watashi';

type SeedLine = { t: number; ja: string; zh: string; romaji: string };

/** 15 条规则短句，日文原文以用户提供的为准 */
const RAW: SeedLine[] = [
  { t: 20.83, ja: '1分おきにLINEして', zh: '每隔一分钟给我发一次消息', romaji: 'ippun oki ni LINE shite' },
  { t: 22.45, ja: '行ってきますのチュー絶対', zh: '出门前必须亲一下', romaji: 'ittekimasu no chuu zettai' },
  { t: 24.13, ja: '女友達？No,no,no', zh: '女性朋友？不行不行不行', romaji: 'onna tomodachi? No, no, no' },
  { t: 25.79, ja: '脳内は私でいっぱい', zh: '脑子里必须全是我', romaji: 'nounai wa watashi de ippai' },
  { t: 27.43, ja: 'ひとりぼっちにしないでね、したら私呪うから', zh: '别把我一个人丢下，不然我会诅咒你', romaji: 'hitoribocchi ni shinaide ne, shitara watashi norou kara' },
  { t: 60.57, ja: '一日1000回ハグをして', zh: '一天要抱我一千次', romaji: 'ichinichi senkai hagu o shite' },
  { t: 62.09, ja: '不味い手料理も残さず食べて', zh: '我做得难吃也要全部吃完', romaji: 'mazui teryouri mo nokosazu tabete' },
  { t: 63.8, ja: 'お風呂は毎晩一緒だよ', zh: '每晚一起洗澡', romaji: 'ofuro wa maiban issho da yo' },
  { t: 65.48, ja: '他との予定はぜーんぶキャンセル', zh: '和其他人的安排全部取消', romaji: 'hoka to no yotei wa zenbu kyanseru' },
  { t: 67.08, ja: '他の子、絶対見ないでね', zh: '绝对不许看别的女生', romaji: 'hoka no ko, zettai minaide ne' },
  { t: 86.97, ja: '私服は、ぜーんぶペアルック', zh: '私服全部穿情侣装', romaji: 'shifuku wa, zenbu pearukku' },
  { t: 88.59, ja: '随時、スマホの抜き打ちチェック', zh: '随时突击查手机', romaji: 'zuiji, sumaho no nukiuchi chekku' },
  { t: 90.3, ja: '元カノ話は、禁句', zh: '不许提前女友', romaji: 'motokano banashi wa, kinku' },
  { t: 93.66, ja: 'おでかけ一生禁止', zh: '一辈子不许出门（你是我的东西）', romaji: 'odekake isshou kinshi' },
  { t: 96.87, ja: '来世もずーっと一緒だよ', zh: '下辈子也要一直在一起', romaji: 'raise mo zutto issho da yo' },
];

/**
 * 歌曲包内容指纹（FNV-1a 32 位）：只看每行的正文 / 译文 / 注音，不看 id 和时间。
 * seed 用它判断「本地那份是不是最新版」。
 */
export const songPackFingerprint = (pack: SongPack): string => {
  const payload = pack.lines.map((l) => `${l.text}\u0001${l.translation ?? ''}\u0001${l.romaji ?? ''}`).join('\u0002');
  let h = 0x811c9dc5;
  for (const ch of payload) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};

export const buildBuiltInSongPack = (): SongPack => {
  const lines: SongLine[] = RAW.map((r, i) => ({
    id: `${BUILTIN_SONG_ID}-${i}`,
    time: r.t,
    text: r.ja,
    translation: r.zh,
    romaji: r.romaji,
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
 * 译文是一段（底部「译文」开关用）；注音**逐行**（\n 连接）。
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
