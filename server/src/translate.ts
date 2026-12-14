/**
 * 整句机器翻译（公开只读）：`GET /translate?q=...&from=en&to=zh`
 *
 * 阅读时「整句看不懂」需要一个轻量 MT 兜底。这里代理免费的 MyMemory 翻译 API
 * （无需 Key），服务端做三件事：① 按 IP 限流防刷；② 内存缓存，同一句不重复打上游；
 * ③ 统一出口，让纯静态 Reader（另一域名、无登录态）也能跨域调用。
 *
 * 与 /dict 一样**不需要登录**；上游不可达 / 超额时返回 ok:false，客户端安静降级，
 * 不阻塞核心阅读。MT 质量有限，仅作「理解辅助」，不替代词典释义。
 */
import type { Hono } from 'hono';

// MyMemory 语言码映射（只开放阅读场景常用的几种，避免被当任意转发器）
const LANG_MAP: Record<string, string> = {
  en: 'en-GB',
  zh: 'zh-CN',
  ja: 'ja-JP',
  ko: 'ko-KR',
  es: 'es-ES',
  fr: 'fr-FR',
  de: 'de-DE',
};

const MAX_LEN = 1000;
const cache = new Map<string, { text: string; at: number }>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 译文稳定，缓存 24h
const CACHE_MAX = 5000;

export const registerTranslateRoutes = (app: Hono<any>, deps: { clientIp: (c: any) => string }): void => {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const RATE_MAX = Number(process.env.TRANSLATE_RATE_LIMIT || 300);
  const WINDOW_MS = 60 * 60 * 1000;
  const limited = (ip: string): boolean => {
    const now = Date.now();
    const rec = hits.get(ip);
    if (!rec || rec.resetAt < now) {
      hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
      return false;
    }
    rec.count += 1;
    return rec.count > RATE_MAX;
  };
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
    for (const [k, v] of cache) if (now - v.at > CACHE_TTL_MS) cache.delete(k);
  }, 10 * 60 * 1000).unref?.();

  app.get('/translate', async (c) => {
    const ip = deps.clientIp(c);
    if (limited(ip)) return c.json({ ok: false, error: 'too many requests' }, 429);

    const q = String(c.req.query('q') || '').trim();
    if (!q) return c.json({ ok: false, error: 'empty text' }, 400);
    if (q.length > MAX_LEN) return c.json({ ok: false, error: 'text too long' }, 400);
    const from = String(c.req.query('from') || 'en').toLowerCase();
    const to = String(c.req.query('to') || 'zh').toLowerCase();
    const src = LANG_MAP[from];
    const dst = LANG_MAP[to];
    if (!src || !dst || src === dst) return c.json({ ok: false, error: 'unsupported language pair' }, 400);

    const key = `${src}|${dst}|${q}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      c.header('Cache-Control', 'public, max-age=86400');
      return c.json({ ok: true, text: hit.text, source: 'mymemory', cached: true });
    }

    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=${encodeURIComponent(`${src}|${dst}`)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const upstream = await fetch(url, { signal: controller.signal }).catch(() => null);
      if (!upstream || !upstream.ok) return c.json({ ok: false, error: 'upstream unavailable' }, 502);
      const data = (await upstream.json().catch(() => null)) as { responseData?: { translatedText?: string }; responseStatus?: number } | null;
      const text = String(data?.responseData?.translatedText || '').trim();
      // MyMemory 偶尔把「无结果 / 配额」提示塞进 translatedText，识别后视为失败
      if (!text || /MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID LANGUAGE/i.test(text)) {
        return c.json({ ok: false, error: 'no translation' }, 502);
      }
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(key, { text, at: Date.now() });
      c.header('Cache-Control', 'public, max-age=86400');
      return c.json({ ok: true, text, source: 'mymemory' });
    } finally {
      clearTimeout(timer);
    }
  });
};
