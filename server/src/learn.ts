import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// 学习记录底座（P1）：reader 上报统一学习事件，pathmora 消费 summary 建学习者模型。
// 复习调度 / 学习计划归 pathmora（P2），这里只负责「记录 + 汇总」，不做调度。
const dataDir = process.env.DATA_DIR || join(process.cwd(), 'data');
mkdirSync(dataDir, { recursive: true });
const db = new Database(join(dataDir, 'linguaflow.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS learn_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    sentence_id TEXT,
    book_id TEXT,
    word TEXT,
    payload TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_learn_user ON learn_events(user_id, at);
`);

const TYPES = new Set(['lookup', 'save_sentence', 'shadow', 'review']);
const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 200) : null);

interface LearnEvent { type?: string; sentenceId?: string; bookId?: string; word?: string; payload?: unknown; at?: number }

export function registerLearnRoutes(app: any, deps: { auth: any }) {
  const { auth } = deps;

  // 批量上报（离线队列补传）。单批 ≤200 条，payload 截断防滥用。
  app.post('/learn/events', auth, async (c: any) => {
    const user = c.get('user');
    const body = await c.req.json().catch(() => null);
    const events: LearnEvent[] = Array.isArray(body?.events) ? body.events : body ? [body] : [];
    if (!events.length) return c.json({ error: 'no events' }, 400);
    if (events.length > 200) return c.json({ error: 'too many events' }, 413);
    const ins = db.prepare('INSERT INTO learn_events (user_id,type,sentence_id,book_id,word,payload,at) VALUES (?,?,?,?,?,?,?)');
    const now = Date.now();
    let accepted = 0;
    const tx = db.transaction((list: LearnEvent[]) => {
      for (const e of list) {
        if (!e || !TYPES.has(String(e.type))) continue;
        ins.run(user.id, e.type, str(e.sentenceId), str(e.bookId), str(e.word), JSON.stringify(e.payload ?? {}).slice(0, 4000), Number(e.at) || now);
        accepted += 1;
      }
    });
    tx(events);
    return c.json({ ok: true, accepted });
  });

  // 学习者模型汇总：已知词 / 弱词 / 收藏句子 / 跟读指标 / 活跃天。供 pathmora 制定计划。
  app.get('/learn/summary', auth, (c: any) => {
    const user = c.get('user');
    const rows = db.prepare('SELECT type,word,payload,at FROM learn_events WHERE user_id=? ORDER BY at ASC').all(user.id) as { type: string; word: string | null; payload: string; at: number }[];
    const known = new Set<string>();
    const weak = new Map<string, number>();
    const counts: Record<string, number> = {};
    const sentences: unknown[] = [];
    const days = new Set<string>();
    let shadowN = 0, accSum = 0, wpmSum = 0;
    for (const r of rows) {
      counts[r.type] = (counts[r.type] || 0) + 1;
      days.add(new Date(r.at).toISOString().slice(0, 10));
      let p: any = {};
      try { p = JSON.parse(r.payload); } catch { /* ignore */ }
      if (r.type === 'review' && r.word) {
        if (p.result === 'good' || p.result === 'easy') known.add(r.word);
        else if (p.result === 'again' || p.result === 'hard') weak.set(r.word, (weak.get(r.word) || 0) + 1);
      }
      if (r.type === 'save_sentence') sentences.push({ word: r.word, ...p, at: r.at });
      if (r.type === 'shadow') { shadowN += 1; accSum += Number(p.accuracy) || 0; wpmSum += Number(p.wpm) || 0; }
    }
    return c.json({
      knownWords: [...known],
      weakWords: [...weak.entries()].map(([word, n]) => ({ word, misses: n })).sort((a, b) => b.misses - a.misses).slice(0, 100),
      counts,
      savedSentences: sentences.slice(-200),
      shadow: shadowN ? { sessions: shadowN, avgAccuracy: Math.round((accSum / shadowN) * 100) / 100, avgWpm: Math.round(wpmSum / shadowN) } : null,
      activityDays: [...days].sort(),
    });
  });
}
