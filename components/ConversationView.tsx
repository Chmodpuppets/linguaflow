import React, { useState, useRef, useEffect } from 'react';
import { UserProfile, ChatCard, DailyTask } from '../types';
import { streamChatCompletion, buildTutorSystemPrompt, generateDailyTasks, hasUsableProvider } from '../services/aiService';
import { addActivity, getLevelInfo } from '../services/storageService';
import { Send, Sparkles, ArrowRight, CheckCircle2, Flame, Gift, Share2 } from 'lucide-react';
import { GlassCard, NeonButton, NeonBadge, AIBadge } from './ui';
import { isAiDisabledError, AI_DISABLED_MESSAGE } from '../services/aiConsent';
import { Markdown } from './ui/Markdown';
import AchievementCard from './AchievementCard';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  cards?: ChatCard[];
}

export type LinkedDialogueDraft = { replies: string[]; turn: number };

interface ConversationViewProps {
  user: UserProfile;
  onStartTask: (task: DailyTask) => void;
  onUpdateUser: (u: UserProfile) => void;
  linkedTask?: { english?: boolean; language?: 'ja' | 'ko' | 'en'; sentence: string; prompts: string[]; draft: LinkedDialogueDraft; onDraftChange: (draft: LinkedDialogueDraft) => void; disabled: boolean; onSubmit: (answer: string) => void };
  /** 一键跳到「我的资料 → 模型设置」（新用户未配 API Key 时的引导） */
  onGoToModelSettings?: () => void;
}

// 欢迎区快捷提示：点击填入输入框，降低「不知道该问什么」的门槛
const SUGGESTIONS = [
  '今天该练什么？',
  '给我一套雅思听力高频场景题',
  '帮我改一篇作文',
  '陪我练一段口语',
];

// 星级任务模块 → 活动记录类型（错题重做归类为词汇复习）
const MODULE_TO_ACTIVITY: Record<DailyTask['module'], 'vocabulary' | 'typing' | 'writing'> = {
  vocabulary: 'vocabulary',
  typing: 'typing',
  writing: 'writing',
  errorbook: 'vocabulary',
};

// 今日任务缓存：按「日期 + 语言」两层键。
// 早期只按日期缓存 → 多语言账号切语言后仍显示上一门语言的任务（日语任务挂在英语账号下）。
const TASKS_KEY = 'linguaflow_daily_tasks';
const todayStr = () => new Date().toISOString().slice(0, 10);

// 通关评价：自评完成质量 1–3 星，XP 按倍率加成
const QUALITY_MULT: Record<number, number> = { 1: 1, 2: 1.5, 3: 2 };
const qualityXp = (task: DailyTask, q: number) => Math.round(task.xp * QUALITY_MULT[q]);
const QUALITY_LABEL: Record<number, string> = { 1: '已完成', 2: '认真完成', 3: '完美通关' };

interface LangDayState {
  tasks: DailyTask[];
  done: Record<string, number>;
  chest: { opened: boolean; reward: number | null };
}
interface DayStore {
  date: string;
  byLang: Record<string, LangDayState>;
}

const EMPTY_DAY: LangDayState = { tasks: [], done: {}, chest: { opened: false, reward: null } };

// 旧格式（{date, tasks} / 旧的 done、chest 两个 key）没有语言标记，无法判断属于哪门语言 → 直接丢弃，
// 当天重新生成一次即可（比把日语任务当成英语任务显示安全）。
const readStore = (): DayStore => {
  try {
    const d = JSON.parse(localStorage.getItem(TASKS_KEY) || 'null');
    if (d?.date === todayStr() && d.byLang && typeof d.byLang === 'object') {
      return { date: d.date, byLang: d.byLang };
    }
  } catch {}
  return { date: todayStr(), byLang: {} };
};

const loadDay = (lang: string): LangDayState | null => {
  const day = readStore().byLang[lang];
  return day && Array.isArray(day.tasks) && day.tasks.length ? { ...EMPTY_DAY, ...day } : null;
};

// 读-改-写：只覆盖当前语言那份，其它语言的今日进度保留
const saveDay = (lang: string, patch: Partial<LangDayState>) => {
  const store = readStore();
  const prev = store.byLang[lang] || EMPTY_DAY;
  const next: DayStore = {
    date: todayStr(),
    byLang: { ...store.byLang, [lang]: { ...prev, ...patch } },
  };
  try { localStorage.setItem(TASKS_KEY, JSON.stringify(next)); } catch {}
};

const ConversationView: React.FC<ConversationViewProps> = ({ user, onStartTask, onUpdateUser, onGoToModelSettings, linkedTask }) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [guidedComposing, setGuidedComposing] = useState(false);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [dailyTasks, setDailyTasks] = useState<DailyTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(true);
  const [doneMap, setDoneMap] = useState<Record<string, number>>(
    () => loadDay(user.learningLanguage)?.done || {}
  );
  const [ratingFor, setRatingFor] = useState<string | null>(null);
  const [chest, setChest] = useState<{ opened: boolean; reward: number | null }>(
    () => loadDay(user.learningLanguage)?.chest || { opened: false, reward: null }
  );
  const [showAchievement, setShowAchievement] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, streaming]);

  // 今日任务：按「日期 + 语言」取缓存，语言一变立刻换成该语言自己的任务与完成态
  // （旧实现只按日期缓存，多语言账号切语言后仍显示日语任务 —— 这是 bug）
  useEffect(() => {
    if (linkedTask) return;
    const lang = user.learningLanguage;
    const day = loadDay(lang);
    setDoneMap(day?.done || {});
    setChest(day?.chest || { opened: false, reward: null });
    if (day) {
      setDailyTasks(day.tasks);
      setTasksLoading(false);
      return;
    }
    let cancelled = false;
    setDailyTasks([]);
    setTasksLoading(true);
    generateDailyTasks(user)
      .then((tasks) => {
        if (cancelled) return;
        setDailyTasks(tasks);
        saveDay(lang, { tasks });
      })
      .catch(() => { if (!cancelled) setDailyTasks([]); })
      .finally(() => { if (!cancelled) setTasksLoading(false); });
    return () => { cancelled = true; };
    // 只跟语言走：等级/XP 变化不需要重新生成（同日同语言结果保持稳定）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.learningLanguage, Boolean(linkedTask)]);

  // 完成任务（带通关质量）：+XP 按质量加成计入现有等级，持久化完成态
  const completeTask = (task: DailyTask, quality: 1 | 2 | 3) => {
    if (doneMap[task.id]) return;
    const xp = qualityXp(task, quality);
    const { user: updated } = addActivity(
      user,
      MODULE_TO_ACTIVITY[task.module],
      user.learningLanguage,
      xp,
      `完成对话台任务：${task.title}（${quality} 星通关）`,
      {}
    );
    const nextDone = { ...doneMap, [task.id]: quality };
    // 连胜口径统一：只由「完成今日产出飞轮」触发（见 storageService.commitDailyStreak），
    // 对话台星任务全清仅给 XP + 宝箱，不再旁路续连胜。
    onUpdateUser(updated);
    setDoneMap(nextDone);
    setRatingFor(null);
    saveDay(user.learningLanguage, { done: nextDone });
  };

  // 开今日宝箱：随机 50–150 XP 额外奖励，当天仅一次
  const openChest = () => {
    if (chest.opened) return;
    const reward = 50 + Math.floor(Math.random() * 101);
    const lang = user.learningLanguage;
    const lp = user.progress[lang];
    const newXp = (lp?.xp || 0) + reward;
    const updated: UserProfile = {
      ...user,
      progress: {
        ...user.progress,
        [lang]: {
          ...lp,
          xp: newXp,
          level: getLevelInfo(newXp).level,
        },
      },
    };
    onUpdateUser(updated);
    setChest({ opened: true, reward });
    saveDay(lang, { chest: { opened: true, reward } });
  };

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || streaming) return;

    const userMsg: ChatMessage = { role: 'user', content: trimmed };
    const withUser = [...messages, userMsg];
    setMessages(withUser);
    setInput('');
    setStreaming(true);

    // 追加空的 assistant 消息占位，流式往里追加
    setMessages((prev) => [...prev, { role: 'assistant', content: '' }]);

    const system = buildTutorSystemPrompt(user);
    const history = withUser
      .filter((m) => m.content.trim())
      .map((m) => ({ role: m.role, content: m.content }));

    try {
      await streamChatCompletion(system, history, (delta) => {
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant') {
            next[next.length - 1] = { ...last, content: last.content + delta };
          }
          return next;
        });
      });
    } catch (e) {
      // 按真实原因给不同提示（别把所有失败都说成「没配 Key」）
      const raw = e instanceof Error ? e.message : String(e);
      const friendly = isAiDisabledError(e)
        ? AI_DISABLED_MESSAGE
        : /未配置 API Key|尚未配置 API Key/.test(raw)
          ? '本站不内置 API Key —— 请先到「我的资料 → 模型设置」填写你自己的密钥。'
          : /限流|429|402|Quota|rate.?limit/i.test(raw)
            ? 'AI 暂时被限流或额度不足（免费模型有每分钟 / 并发限制），请等 10–30 秒再试，或在「模型设置」换一个模型 / 厂商。'
            : /401|403|invalid.*key|unauthorized/i.test(raw)
              ? '密钥无效或没有权限：请到「我的资料 → 模型设置」检查 Key 与厂商是否匹配（智谱 Key 要填在「智谱 GLM」里）。'
              : `AI 暂时不可用：${raw.slice(0, 140)}`;
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === 'assistant' && !last.content) {
          next[next.length - 1] = { ...last, content: friendly };
        }
        return next;
      });
    } finally {
      // 流式结束仍无内容（空响应）→ 兜底文案，避免用户消息孤零零挂着
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === 'assistant' && !last.content) {
          const next = [...prev];
          next[next.length - 1] = { ...last, content: '（AI 没有返回内容，请重试或换个问法。）' };
          return next;
        }
        return prev;
      });
      setStreaming(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  };

  const pickSuggestion = (s: string) => {
    setInput(s);
    textareaRef.current?.focus();
  };

  if (linkedTask) {
    const { replies: guidedReplies, turn: guidedTurn } = linkedTask.draft;
    const updateReply = (value: string) => {
      const replies = [...guidedReplies];
      replies[guidedTurn] = value;
      linkedTask.onDraftChange({ replies, turn: guidedTurn });
    };
    const reply = guidedReplies[guidedTurn] ?? '';
    const isLast = guidedTurn === linkedTask.prompts.length - 1;
    const language = linkedTask.language ?? 'en';
    const script = language === 'ko' ? /\p{Script=Hangul}/gu
      : language === 'ja' ? /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu : /[a-z]+/gi;
    const canContinue = !guidedComposing && ((language === 'en' ? reply : reply.normalize('NFC')).match(script)?.length ?? 0) >= (language === 'en' ? 2 : 4);
    return <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (linkedTask.disabled || !canContinue) return;
      if (isLast) linkedTask.onSubmit(linkedTask.prompts.map((_, index) => guidedReplies[index]?.trim()).join('\n'));
      else linkedTask.onDraftChange({ replies: guidedReplies, turn: guidedTurn + 1 });
    }}>
      <blockquote lang={language} className="break-words rounded-lg border border-line p-4 text-gray-200">{linkedTask.sentence}</blockquote>
      <div className="space-y-2">
        <p className="text-sm text-muted">{linkedTask.english ? `Turn ${guidedTurn + 1} of ${linkedTask.prompts.length}` : `第 ${guidedTurn + 1} 轮 / 共 ${linkedTask.prompts.length} 轮`}</p>
        <label className="block space-y-2">
          <span lang={language}>{linkedTask.prompts[guidedTurn]}</span>
          <input type="text" value={reply} disabled={linkedTask.disabled} maxLength={1000} lang={language}
            aria-label={language === 'ko' ? (linkedTask.english ? 'My reply in Korean' : '我的韩语回答')
              : language === 'ja' ? (linkedTask.english ? 'My reply in Japanese' : '我的日语回答') : (linkedTask.english ? 'My reply in English' : '我的英文回答')}
            aria-describedby={language !== 'en' ? 'dialogue-reply-help' : undefined}
            onCompositionStart={() => setGuidedComposing(true)} onCompositionEnd={event => {
              updateReply(event.currentTarget.value);
              setGuidedComposing(false);
            }}
            onChange={event => updateReply(event.target.value)}
            className="block w-full rounded-lg border border-line bg-surface-2 p-3 text-white" />
        </label>
        {language !== 'en' && <p id="dialogue-reply-help" className="text-sm text-muted">
          {language === 'ko' ? (linkedTask.english ? 'Use at least four Hangul characters in each reply.' : '每轮至少写 4 个韩文字。')
            : (linkedTask.english ? 'Use at least four kana or kanji characters in each reply.' : '每轮至少写 4 个假名或汉字。')}
        </p>}
      </div>
      <div className="flex flex-wrap gap-3">
        {guidedTurn > 0 && <button type="button" disabled={linkedTask.disabled || guidedComposing} onClick={() => linkedTask.onDraftChange({ replies: guidedReplies, turn: guidedTurn - 1 })}
          className="min-h-11 rounded-lg border border-violet-400 px-4">{linkedTask.english ? 'Previous turn' : '上一轮'}</button>}
        <button type="submit" disabled={linkedTask.disabled || !canContinue}
          className="min-h-11 rounded-lg bg-violet-600 px-4 disabled:opacity-50">{isLast ? (linkedTask.english ? 'Save all three replies' : '保存三轮回答') : (linkedTask.english ? 'Next turn' : '下一轮')}</button>
      </div>
    </form>;
  }

  return (
    <div className="mx-auto max-w-4xl flex flex-col">
      {/* 欢迎区：仅无历史时展示 */}
      {messages.length === 0 && (
        <div className="mb-6 space-y-4">
          {/* 新用户引导：本站不内置 API Key，先带用户去申请免费的 */}
          {!hasUsableProvider() && (
            <div className="rounded-2xl border border-amber-400/30 bg-amber-400/10 p-5">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-400/15 text-xl">🔑</div>
                <div className="flex-1">
                  <p className="font-semibold text-white">先填一个你自己的 API Key，才能开始对话</p>
                  <p className="mt-1 text-sm text-muted leading-relaxed">
                    本站不内置任何密钥。下面几家都有免费额度，注册两分钟就能拿到：
                  </p>
                  <div className="mt-3 space-y-1.5">
                    {[
                      { name: '智谱 GLM', desc: '注册即送免费额度 · 推荐先用', url: 'https://open.bigmodel.cn' },
                      { name: '阿里云百炼（Qwen）', desc: '有免费 token 额度', url: 'https://bailian.console.aliyun.com' },
                      { name: 'OpenRouter', desc: '部分模型免费', url: 'https://openrouter.ai/keys' },
                    ].map((p) => (
                      <a
                        key={p.name}
                        href={p.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 transition-colors hover:border-amber-300/40 hover:bg-amber-400/10"
                      >
                        <span className="text-sm font-semibold text-white">{p.name}</span>
                        <span className="text-[11px] text-muted">{p.desc} ↗</span>
                      </a>
                    ))}
                  </div>
                  {onGoToModelSettings && (
                    <button
                      onClick={onGoToModelSettings}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-neon px-3 py-2 text-sm font-bold text-white transition-all hover:brightness-110"
                    >
                      去填写 Key <ArrowRight size={15} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-white/[0.07] bg-surface-2/60 backdrop-blur-sm p-4 md:p-6">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neon/15 text-violet-300">
                <Sparkles size={20} />
              </div>
              <div className="flex-1">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-semibold text-white">我是你的学习向导</p>
                  <button
                    onClick={() => setShowAchievement(true)}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg border border-neon/25 bg-neon/10 px-2.5 py-1 text-xs font-semibold text-violet-300 transition-colors hover:border-neon/60 hover:text-white"
                  >
                    <Share2 size={14} /> 分享成就
                  </button>
                </div>
                <p className="mt-1 text-sm text-muted leading-relaxed">
                  不用想「现在该练哪个」。告诉我你的目标或状态，我判断你该练什么、带你去练。
                  可以出题、改作文、陪练口语，也可以直接问「今天该练什么」。
                </p>
              </div>
            </div>
          </div>

          {/* 今日星级任务 */}
          {tasksLoading && (
            <div className="space-y-2">
              <p className="text-xs text-faint">正在为你规划今日任务…</p>
            </div>
          )}
          {!tasksLoading && dailyTasks.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-faint">今日任务 · 按你的等级推荐</p>
                <span className="text-xs font-semibold text-muted">{Object.keys(doneMap).length}/{dailyTasks.length} 完成</span>
              </div>
              {dailyTasks.map((t) => (
                <StarTaskCard
                  key={t.id}
                  task={t}
                  done={t.id in doneMap}
                  quality={doneMap[t.id] || 0}
                  ratingOpen={ratingFor === t.id}
                  onStart={() => onStartTask(t)}
                  onOpenRating={() => setRatingFor(t.id)}
                  onRate={(q) => completeTask(t, q)}
                  onCancelRating={() => setRatingFor(null)}
                />
              ))}
              {Object.keys(doneMap).length >= dailyTasks.length && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 rounded-xl border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-sm text-amber-300">
                    <Flame size={16} /> 今日任务全部完成！去「今日」完成产出飞轮，点亮今日连胜 🔥
                  </div>
                  {chest.opened ? (
                    <div className="flex items-center gap-2 rounded-xl border border-emerald-400/20 bg-emerald-400/10 px-3 py-2 text-sm text-emerald-300">
                      <Gift size={16} /> 宝箱已开启：+{chest.reward} XP
                    </div>
                  ) : (
                    <button
                      onClick={openChest}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-3 text-sm font-semibold text-amber-300 transition-colors hover:bg-amber-400/20"
                    >
                      <Gift size={16} /> 开启今日宝箱
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => pickSuggestion(s)}
                className="rounded-full border border-neon/25 bg-surface-2/60 px-4 py-2 text-sm text-muted transition-colors hover:border-neon/60 hover:text-white"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 消息流 */}
      <div className="space-y-4">
        {messages.map((m, i) =>
          // 流式占位消息（content 为空的 assistant）由下方打字指示器呈现，
          // 不重复渲染成空气泡，避免出现「头像+空泡」和「头像+…」两行
          m.role === 'assistant' && m.content === '' ? null : (
            <MessageBubble key={i} msg={m} />
          )
        )}

        {streaming && messages[messages.length - 1]?.content === '' && (
          <div className="flex gap-3">
            <AIAvatar />
            <div className="flex items-center gap-1 rounded-2xl rounded-tl-sm border border-white/[0.07] bg-surface-2/70 px-4 py-3">
              <span className="h-2 w-2 animate-bounce rounded-full bg-neon/60" />
              <span className="h-2 w-2 animate-bounce rounded-full bg-neon/60" style={{ animationDelay: '0.15s' }} />
              <span className="h-2 w-2 animate-bounce rounded-full bg-neon/60" style={{ animationDelay: '0.3s' }} />
            </div>
          </div>
        )}
      </div>

      <div ref={bottomRef} />

      {/* 输入区 */}
      <div className="mt-6 rounded-2xl border border-white/[0.07] bg-surface-2/70 backdrop-blur-sm p-3">
        <div className="flex items-end gap-3">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            rows={2}
            placeholder="问 AI 教练任何事，或让它调出练习…"
            className="flex-1 resize-none bg-transparent text-body placeholder:text-faint outline-none text-sm leading-relaxed"
          />
          <NeonButton onClick={() => send(input)} disabled={!input.trim() || streaming} size="md">
            <Send size={16} />
            发送
          </NeonButton>
        </div>
        <div className="mt-1.5 flex items-center justify-between">
          <p className="text-[11px] text-faint">Enter 发送 · Shift+Enter 换行</p>
          <button
            onClick={() => setShowAchievement(true)}
            className="flex items-center gap-1 text-[11px] text-faint transition-colors hover:text-white"
          >
            <Share2 size={12} /> 分享成就
          </button>
        </div>
      </div>

      {showAchievement && <AchievementCard user={user} onClose={() => setShowAchievement(false)} />}
    </div>
  );
};

const AIAvatar = () => (
  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-neon/15 text-violet-300">
    <Sparkles size={16} />
  </div>
);

const MessageBubble: React.FC<{ msg: ChatMessage }> = ({ msg }) => {
  const isUser = msg.role === 'user';
  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-gradient-to-r from-neon via-primary to-neon-2 px-4 py-3 text-sm text-white leading-relaxed whitespace-pre-wrap">
          {msg.content}
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-3">
      <AIAvatar />
      <div className="max-w-[85%] space-y-3">
        <div className="rounded-2xl rounded-tl-sm border border-white/[0.07] bg-surface-2/70 px-4 py-3 text-sm text-body leading-relaxed">
          <Markdown>{msg.content}</Markdown>
        </div>
        {msg.content && <AIBadge />}
        {msg.cards && msg.cards.length > 0 && (
          <div className="space-y-2">
            {msg.cards.map((c) => <CardBlock key={c.id} card={c} />)}
          </div>
        )}
      </div>
    </div>
  );
};

// 通用结果卡片（未来 AI 结构化产出复用）
const CardBlock: React.FC<{ card: ChatCard }> = ({ card }) => (
  <GlassCard subtle className="overflow-hidden">
    <div className="flex items-center justify-between border-b border-white/5 px-4 py-3">
      <span className="text-sm font-semibold text-white">{card.title}</span>
      {card.actionMode && <NeonBadge tone="neon">可操作</NeonBadge>}
    </div>
    <ul className="space-y-2 px-4 py-3">
      {card.items.map((it, i) => (
        <li key={i} className="flex items-start gap-2 text-sm text-body">
          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-neon" />
          <span>{it}</span>
        </li>
      ))}
    </ul>
    {card.actionLabel && (
      <div className="border-t border-white/5 px-4 py-2.5">
        <button className="flex items-center gap-1 text-sm font-semibold text-violet-300 transition-colors hover:text-white">
          {card.actionLabel} <ArrowRight size={14} />
        </button>
      </div>
    )}
  </GlassCard>
);

const MODULE_LABEL: Record<DailyTask['module'], string> = {
  vocabulary: '词汇',
  typing: '打字',
  writing: '写作',
  errorbook: '错题',
};

const StarTaskCard: React.FC<{
  task: DailyTask;
  done: boolean;
  quality: number;
  ratingOpen: boolean;
  onStart: () => void;
  onOpenRating: () => void;
  onRate: (q: 1 | 2 | 3) => void;
  onCancelRating: () => void;
}> = ({ task, done, quality, ratingOpen, onStart, onOpenRating, onRate, onCancelRating }) => (
  <GlassCard subtle className={`p-4 ${done ? 'opacity-70' : ''}`}>
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm tracking-wide text-amber-300">{'★'.repeat(task.star)}{'☆'.repeat(5 - task.star)}</span>
          <span className="text-[11px] text-faint">{MODULE_LABEL[task.module]}</span>
        </div>
        <p className={`mt-1 text-sm font-semibold text-white ${done ? 'line-through text-muted' : ''}`}>{task.title}</p>
        {task.detail && <p className="mt-0.5 text-xs text-muted">{task.detail}</p>}
      </div>
      <div className="shrink-0 text-right">
        <div className="text-sm font-bold text-white">{task.durationMin} min</div>
        <div className="text-[11px] text-faint">+{task.xp} XP</div>
      </div>
    </div>

    {/* 通关评价：完成后自评质量 1–3 星，XP 按倍率加成 */}
    {ratingOpen && (
      <div className="mt-3 rounded-lg border border-neon/20 bg-surface-2/70 p-3">
        <p className="text-xs text-muted">这次练得怎么样？</p>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {([1, 2, 3] as const).map((q) => (
            <button
              key={q}
              onClick={() => onRate(q)}
              className="rounded-lg border border-white/10 bg-white/5 px-2 py-2 text-center transition-colors hover:border-amber-300/50 hover:bg-amber-400/10"
            >
              <div className="text-sm text-amber-300">{'★'.repeat(q)}</div>
              <div className="mt-0.5 text-[11px] text-muted">+{qualityXp(task, q)} XP</div>
            </button>
          ))}
        </div>
        <button onClick={onCancelRating} className="mt-2 text-[11px] text-faint transition-colors hover:text-muted">取消</button>
      </div>
    )}

    <div className="mt-3 flex items-center justify-end gap-2 border-t border-white/5 pt-3">
      {done ? (
        <span className="flex items-center gap-1.5 text-sm font-semibold text-emerald-400">
          <CheckCircle2 size={16} />
          <span className="text-xs tracking-wide text-amber-300">{'★'.repeat(quality || 1)}</span>
          {QUALITY_LABEL[quality] || '已完成'}
        </span>
      ) : (
        <>
          <button
            onClick={onOpenRating}
            className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-400/20"
          >
            完成
          </button>
          <button
            onClick={onStart}
            className="rounded-lg bg-gradient-to-r from-neon via-primary to-neon-2 px-3 py-1.5 text-xs font-bold text-white transition-all hover:brightness-110"
          >
            开始
          </button>
        </>
      )}
    </div>
  </GlassCard>
);

export default ConversationView;
