
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { TypingContent, UserProfile, UserContent, CEFRLevel, VocabularyItem, Book, Language } from '../types';
import { KANA_DRILLS, buildKanaContent } from '../data/kanaDrills';
import { generateTypingContent, generateSpeech, playWord, cancelSpeech, languageToSpeechLang } from '../services/aiService';
import type { ReadingAssist } from '../services/aiService';
import { lookupWord, type DictEntry } from '../services/dictionary';
import { detectDictLang, dictLangToLanguage, normalizeDictLang } from '../services/dictLang';
import { saveSentence } from '../services/sentenceBank';
import { addBookWord } from '../services/bookVocab';
import { addActivity, getLibrary, saveLibraryItem, saveVocabularyItem, getTypingLibraryItems, saveTypingLibraryItem, deleteTypingLibraryItem, touchTypingLibraryItem, TypingLibraryItem, updateBookProgress } from '../services/storageService';
import { TYPING_STAGES, DRILL_TOPICS } from '../constants';
import { RefreshCw, Play, Keyboard, Eye, EyeOff, BookOpen, Zap, Star, Sparkles, LayoutGrid, Book as BookIcon, Volume2, StopCircle, Mic, Square, Trash2, Ear, Pause, X, Lock, CheckCircle2, Swords, Crown, ShieldAlert, Plus, Check, Bookmark, Library, Repeat, ChevronLeft, ChevronRight } from 'lucide-react';
import TtsAudioPlayer, { TtsAudioPlayerHandle } from './TtsAudioPlayer';
import ReadingStudioPanel from './ReadingStudioPanel';

interface TypingViewProps {
  user: UserProfile;
  onComplete: (user: UserProfile) => void;
  linkedEnglish?: boolean;
  linkedInput?: { value: string; disabled: boolean; onChange: (value: string) => void };
  onLinkedResult?: (typed: string) => void;
  initialData?: { text: string; title: string; notes?: string } | null;
  book?: Book | null;
  onExitBook?: () => void;
  /** 从「今日任务 → 五十音练习」直达时预置的关卡 id */
  initialKana?: string | null;
}

// --- Helper: Safe ID Generation ---
function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
}

// --- 记忆化分段组件：把连续同状态（未输入/正确/错误）的字符合并成一个
//     span，长文本下 DOM 节点数从 N 降到「状态切换次数」(通常仅几十个)，
//     每次按键只需协调几十个节点，从根本上消除打字卡顿 ---
interface RunSpanProps {
    text: string;
    status: 'untyped' | 'correct' | 'wrong';
}
const RunSpan = React.memo(({ text, status }: RunSpanProps) => {
    const cls =
        status === 'correct'
            ? 'text-emerald-400'
            : status === 'wrong'
            ? 'text-red-400 underline decoration-red-500/70 decoration-wavy underline-offset-4'
            : 'text-muted';
    // 收尾连续空格 → \u00A0：inline span 边界的普通空格会被 HTML 折叠规则吞掉（变宽 0），
    // 导致"Other 空格"看起来紧贴下一个字符、像"字消失"。换成不间断空格即可。
    const safe = text.replace(/^\s+|\s+$/g, (m) => '\u00A0'.repeat(m.length)) || text;
    // transition-colors：字符状态切换（灰→绿/红）颜色平滑过渡，对齐 TypeLit 的 color 30ms 渐变
    return <span className={`${cls} transition-colors duration-75`}>{safe}</span>;
});

// --- 原文 token 化：把含换行的文本拆成 text / break / para ---
// - text：连续非 \n 字符（可见字符，计入 inputValue 索引）
// - break：单个 \n → 软换行（<br>）
// - para：连续 \n\n+ → 段落分隔（块级留白）
interface TextToken {
    type: 'text' | 'break' | 'para';
    content?: string;
}
const tokenizeText = (rawText: string): TextToken[] => {
    const tokens: TextToken[] = [];
    let i = 0;
    let buf = '';
    const flush = () => {
        if (buf) {
            tokens.push({ type: 'text', content: buf });
            buf = '';
        }
    };
    while (i < rawText.length) {
        if (rawText[i] === '\n') {
            let j = i;
            while (j < rawText.length && rawText[j] === '\n') j++;
            const count = j - i;
            flush();
            tokens.push(count >= 2 ? { type: 'para' } : { type: 'break' });
            i = j;
        } else {
            buf += rawText[i];
            i++;
        }
    }
    flush();
    return tokens;
};

/**
 * 逐行注音：注音里的行数与正文行数一致时，返回逐行注音数组（供贴在对应正文行上方）；
 * 否则返回 null，调用方退回「顶部一整段」的老展示。
 * 只按行数对齐：单行注音 / 行数对不上（旧记忆库条目、AI 生成的整段注音）都不受影响。
 */
const splitLineGuides = (text: string, guide: string): string[] | null => {
    if (!guide || !text || !guide.includes('\n')) return null;
    const textLines = text.split('\n');
    const guideLines = guide.split('\n');
    if (textLines.length < 2 || textLines.length !== guideLines.length) return null;
    return guideLines.map((g) => g.trim());
};

// --- Helper: Parse Notes for Context ---
const LATIN_SCRIPT_LANGUAGES = new Set(['English', 'Spanish', 'French', 'German', 'Italian']);

const parseNotes = (notes: string) => {
    const translationMatch = notes.match(/\[Translation\]\n([\s\S]*?)(?=\n\[|$)/);
    const phoneticMatch = notes.match(/\[Phonetic Guide\]\n([\s\S]*?)(?=\n\[|$)/);
    return {
        translation: translationMatch ? translationMatch[1].trim() : "暂无译文",
        phoneticGuide: phoneticMatch ? phoneticMatch[1].trim() : ""
    };
};

// --- Audio: AI TTS now uses the browser's Web Speech API (see generateSpeech) ---

function typingAccuracy(target: string, answer: string) {
  if (!target || !answer) return 100;
  let correct = 0;
  const count = Math.min(target.length, answer.length);
  for (let index = 0; index < count; index++) {
    if (answer[index] === target[index]) correct++;
  }
  return Math.round((correct / answer.length) * 100);
}

const TypingView: React.FC<TypingViewProps> = ({ user, onComplete, initialData, book, onExitBook, initialKana, onLinkedResult, linkedInput, linkedEnglish = false }) => {
  const [content, setContent] = useState<TypingContent | null>(null);
  const [activeStage, setActiveStage] = useState<typeof TYPING_STAGES[0] | null>(null);
  // 书架分页模式：当前页索引
  const [bookPage, setBookPage] = useState(0);

  const [localInput, setInputValue] = useState('');
  const inputValue = linkedInput?.value ?? localInput;
  const [startTime, setStartTime] = useState<number | null>(null);
  const [wpm, setWpm] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [showPhonetic, setShowPhonetic] = useState(true);
  const [showTranslation, setShowTranslation] = useState(false);
  const [finished, setFinished] = useState(false);
  const [passedStage, setPassedStage] = useState(false);
  const [savedToLibrary, setSavedToLibrary] = useState(false);
  
  // Track if current content is from AI (for auto-saving)
  const [isAISource, setIsAISource] = useState(false);
  
  // Error state for API issues
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Vocabulary state
  const [addedVocabWords, setAddedVocabWords] = useState<Set<string>>(new Set());

  // Audio State (AI TTS via Web Speech API)
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  // TTS 复读播放器 ref：toolbar 的「朗读」按钮通过它触发播放/暂停
  const ttsPlayerRef = useRef<TtsAudioPlayerHandle | null>(null);
  const [ttsPlayerVisible, setTtsPlayerVisible] = useState(false);
  // 首次点击 toolbar「朗读」会先把面板拉起 + 自动开始播放
  const ttsShouldAutoplayRef = useRef(false);
  
  // Recording State (User Voice)
  const [isRecording, setIsRecording] = useState(false);
  const [userAudioUrl, setUserAudioUrl] = useState<string | null>(null);
  const [isPlayingUser, setIsPlayingUser] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const userAudioPlayerRef = useRef<HTMLAudioElement | null>(null);

  // Selection Mode State
  const [activeTab, setActiveTab] = useState<'campaign' | 'practice' | 'memory' | 'typinglib'>('campaign');
  const [libraryItems, setLibraryItems] = useState<UserContent[]>([]);
  const [typingLib, setTypingLib] = useState<TypingLibraryItem[]>(() => getTypingLibraryItems(user.learningLanguage));
  
  const inputRef = useRef<HTMLInputElement>(null);
  const textContainerRef = useRef<HTMLDivElement>(null);
  const textContentRef = useRef<HTMLDivElement>(null);
  const currentCharRef = useRef<HTMLSpanElement>(null);

  // 平滑光标：覆盖层的绝对坐标（相对文本内容区），随当前字符位置平滑滑动
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  // 缓存「可见字符」长度（剔除 \n 段分隔），用于进度/准确率/XP 等所有以字符为单位的指标
  const visibleLength = useMemo(
    () => (content?.text ?? '').replace(/\n/g, '').length,
    [content?.text]
  );

  const [localAccuracy, setAccuracy] = useState(100);
  const accuracy = linkedInput ? typingAccuracy((content?.text ?? '').replace(/\n/g, ''), inputValue) : localAccuracy;

  useEffect(() => {
      setLibraryItems(getLibrary().filter(i => i.language === user.learningLanguage));
      setTypingLib(getTypingLibraryItems(user.learningLanguage));
  }, [user.learningLanguage]);

  // Cleanup audio on unmount
  useEffect(() => {
      return () => {
          cancelSpeech();
          ttsPlayerRef.current?.stop();
          if (userAudioUrl) {
              URL.revokeObjectURL(userAudioUrl);
          }
      };
  }, []);

  // Reset and stop audio when content changes
  useEffect(() => {
      cancelSpeech();
      setIsSpeaking(false);
      ttsPlayerRef.current?.stop();
      setTtsPlayerVisible(false);
      deleteUserRecording();
      setSavedToLibrary(false);
      setAddedVocabWords(new Set());
      setErrorMsg(null);
      // Reset accuracy for the new drill
      setAccuracy(100);
      // 重置平滑光标覆盖层位置
      setCursorPos(null);
      // 新练习开始时文本区回到顶部
      if (textContainerRef.current) {
          textContainerRef.current.scrollTop = 0;
      }
  }, [content]);

  // 平滑光标定位 + 保持可视：
  // - rAF 节流，每次只测量「当前字符」单个元素（getBoundingClientRect 开销小，非全量测量）
  // - 用 transform 定位覆盖层并配 transition，光标平滑滑到下一字符（对齐 TypeLit 的顺滑感）
  // - focus 语义：只有「输入推进光标」才把字符滚进视口（followCursor=true）；
  //   用户手动滚动时只重测覆盖层坐标，绝不抢滚动权 —— 否则光标在第 0 字时
  //   每次下滑都被 scrollIntoView 拽回顶部，长文/书页永远读不到下面（2026-10-26 修）
  useEffect(() => {
      if (!content || finished) return;
      const measure = (followCursor: boolean) => {
          const charEl = currentCharRef.current;
          const contentEl = textContentRef.current;
          const container = textContainerRef.current;
          if (!charEl || !contentEl) return;
          const c = charEl.getBoundingClientRect();
          const b = contentEl.getBoundingClientRect();
          // 坐标未变就返回同一个对象 → React bail out，避免滚动时整段文本（上千 span）每帧重渲
          const next = {
              x: Math.round(c.left - b.left),
              y: Math.round(c.top - b.top),
              w: Math.round(c.width),
              h: Math.round(c.height),
          };
          setCursorPos((prev) =>
              prev && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h ? prev : next
          );
          if (followCursor && container) {
              // 只调容器自身 scrollTop：不用 scrollIntoView，避免连带滚动整页/外层滚动链
              const cb = container.getBoundingClientRect();
              const pad = 12;
              if (c.top < cb.top + pad) {
                  container.scrollTop -= cb.top + pad - c.top;
              } else if (c.bottom > cb.bottom - pad) {
                  container.scrollTop += c.bottom - (cb.bottom - pad);
              }
          }
      };
      const raf = requestAnimationFrame(() => measure(true));
      const container = textContainerRef.current;
      const onScroll = () => requestAnimationFrame(() => measure(false));
      container?.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('resize', onScroll);
      return () => {
          cancelAnimationFrame(raf);
          container?.removeEventListener('scroll', onScroll);
          window.removeEventListener('resize', onScroll);
      };
  }, [inputValue, content, finished]);

  // 切换回该标签页时自动恢复输入焦点，避免光标离开后需要再点一次卡片
  useEffect(() => {
      const onWinFocus = () => {
          if (content && !finished) {
              inputRef.current?.focus();
          }
      };
      window.addEventListener('focus', onWinFocus);
      return () => window.removeEventListener('focus', onWinFocus);
  }, [content, finished]);

  // --- Audio Engine Logic (delegated to TtsAudioPlayer) ---
  // 工具栏的「朗读」按钮通过 ref 调用播放器；播放器自己管理 url / 进度 / AB / 循环。
  // 这里只保留启停 + 显隐控制。

  const stopAudio = () => {
      ttsPlayerRef.current?.stop();
      setIsSpeaking(false);
  };

  const togglePlayback = useCallback(async () => {
      if (!content) return;
      const handle = ttsPlayerRef.current;
      // 第一次点击 → 拉起播放器（面板稍后由下一个 effect 自动开始播放）
      if (!ttsPlayerVisible || !handle) {
          setTtsPlayerVisible(true);
          ttsShouldAutoplayRef.current = true;
          return;
      }
      if (handle.isPlaying()) {
          handle.pause();
          setIsSpeaking(false);
      } else {
          await handle.play();
          setIsSpeaking(true);
      }
  }, [content, ttsPlayerVisible]);

  // 面板挂载 + 标记 autoplay 时，自动触发首次播放
  useEffect(() => {
      if (ttsPlayerVisible && ttsShouldAutoplayRef.current && ttsPlayerRef.current) {
          ttsShouldAutoplayRef.current = false;
          ttsPlayerRef.current.play().then(() => setIsSpeaking(true)).catch(() => {});
      }
  }, [ttsPlayerVisible, content?.text]);

  const toggleSpeed = () => {
      const speeds = [0.75, 1.0, 1.25];
      const nextIdx = (speeds.indexOf(playbackSpeed) + 1) % speeds.length;
      setPlaybackSpeed(speeds[nextIdx]);
  };

  // --- User Recording Logic ---
  const startRecording = async () => {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mediaRecorder = new MediaRecorder(stream);
        mediaRecorderRef.current = mediaRecorder;
        chunksRef.current = [];

        mediaRecorder.ondataavailable = (e) => {
            if (e.data.size > 0) chunksRef.current.push(e.data);
        };

        mediaRecorder.onstop = () => {
            const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
            const url = URL.createObjectURL(blob);
            setUserAudioUrl(url);
            stream.getTracks().forEach(track => track.stop());
        };

        mediaRecorder.start();
        setIsRecording(true);
    } catch (err) {
        alert("无法访问麦克风。");
    }
  };

  const stopRecording = () => {
      if (mediaRecorderRef.current && isRecording) {
          mediaRecorderRef.current.stop();
          setIsRecording(false);
      }
  };

  const playUserRecording = () => {
      if (!userAudioUrl) return;
      if (isPlayingUser && userAudioPlayerRef.current) {
          userAudioPlayerRef.current.pause();
          userAudioPlayerRef.current.currentTime = 0;
          setIsPlayingUser(false);
          return;
      }
      const audio = new Audio(userAudioUrl);
      userAudioPlayerRef.current = audio;
      audio.onended = () => setIsPlayingUser(false);
      setIsPlayingUser(true);
      audio.play();
  };

  const deleteUserRecording = () => {
      if (userAudioPlayerRef.current) {
          userAudioPlayerRef.current.pause();
          userAudioPlayerRef.current = null;
      }
      setIsPlayingUser(false);
      if (userAudioUrl) {
          URL.revokeObjectURL(userAudioUrl);
          setUserAudioUrl(null);
      }
  };

  // --- Vocabulary Logic ---

  const handleAddVocabulary = (vocabItem: { word: string; meaning: string; partOfSpeech: string }) => {
      if (addedVocabWords.has(vocabItem.word)) return;

      const newItem: VocabularyItem = {
          id: generateId(),
          word: vocabItem.word,
          definition: vocabItem.meaning,
          exampleSentence: "", // Could be enhanced in future
          partOfSpeech: vocabItem.partOfSpeech,
          language: user.learningLanguage,
          createdAt: Date.now()
      };

      saveVocabularyItem(newItem);
      setAddedVocabWords(prev => new Set(prev).add(vocabItem.word));
      // 记一笔「这本书收藏了这个词」，右栏「我的生词」跨天也能看到
      if (book) {
          addBookWord(book.id, vocabItem.word, vocabItem.meaning);
          setCollectRev(v => v + 1);
      }
  };

  // --- 右栏宽度 / 折叠（持久化）---
  const RAIL_MIN = 280;
  const RAIL_MAX = 560;
  const [railWidth, setRailWidth] = useState<number>(() => {
      const saved = Number(localStorage.getItem('linguaflow_rail_width'));
      return Number.isFinite(saved) && saved >= RAIL_MIN && saved <= RAIL_MAX ? saved : 340;
  });
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => localStorage.getItem('linguaflow_rail_collapsed') === '1');
  const [isWide, setIsWide] = useState<boolean>(() => window.matchMedia('(min-width: 1280px)').matches);
  const railWidthRef = useRef(railWidth);
  railWidthRef.current = railWidth;

  useEffect(() => {
      const mq = window.matchMedia('(min-width: 1280px)');
      const onChange = () => setIsWide(mq.matches);
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
  }, []);

  const handleRailResizeStart = (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = railWidthRef.current;
      const onMove = (ev: MouseEvent) => {
          setRailWidth(Math.min(RAIL_MAX, Math.max(RAIL_MIN, startW - (ev.clientX - startX))));
      };
      const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          try {
              localStorage.setItem('linguaflow_rail_width', String(Math.round(railWidthRef.current)));
          } catch {
              /* ignore */
          }
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
  };

  const toggleRail = () => {
      setRailCollapsed(prev => {
          const next = !prev;
          try {
              localStorage.setItem('linguaflow_rail_collapsed', next ? '1' : '0');
          } catch {
              /* ignore */
          }
          return next;
      });
  };

  // --- 划词 / 划句收藏（正文里选中文本 → 浮出操作） ---
  const [selChip, setSelChip] = useState<{ text: string; single: boolean; x: number; y: number } | null>(null);
  const [collectRev, setCollectRev] = useState(0);
  const textCardRef = useRef<HTMLDivElement | null>(null);
  // 当前页 AI 提取结果（用于划词时补上释义/词性），不参与渲染
  const assistRef = useRef<ReadingAssist | null>(null);
  // 划词释义：本地 / 服务器词典，不调用 AI
  const [selGloss, setSelGloss] = useState<DictEntry | null>(null);
  // 划词发音：短暂高亮，1.8s 后自动复位（playWord 是 fire-and-forget，没有 onEnd 回调）
  const [speaking, setSpeaking] = useState(false);
  const speakTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (speakTimer.current) clearTimeout(speakTimer.current); }, []);

  /** 选中文本该用哪种语音：书库语言优先，但按文字系统纠偏（学日语时划到英文词要读英文）。 */
  const speechLang = useMemo<Language>(() => {
      const raw = String(book?.language || user.learningLanguage || '');
      const short = normalizeDictLang(raw);
      if (short) return dictLangToLanguage(short);
      return Object.values(Language).includes(raw as Language) ? (raw as Language) : Language.English;
  }, [book?.language, user.learningLanguage]);

  const handleSpeakSelected = useCallback((text: string) => {
      const w = text.trim();
      if (!w) return;
      const detected = detectDictLang(w);
      let lang = speechLang;
      if (detected) lang = dictLangToLanguage(detected);
      else if (/^[\p{L}\s'-]+$/u.test(w) && (speechLang === Language.Japanese || speechLang === Language.Korean)) {
          lang = Language.English;
      }
      playWord(w, lang);
      setSpeaking(true);
      if (speakTimer.current) clearTimeout(speakTimer.current);
      speakTimer.current = setTimeout(() => setSpeaking(false), 1800);
  }, [speechLang]);

  useEffect(() => {
      setSelGloss(null);
      if (!selChip?.single) return;
      let alive = true;
      void lookupWord(selChip.text, book?.language || user.learningLanguage).then((hit) => {
          if (alive) setSelGloss(hit);
      });
      return () => { alive = false; };
  }, [selChip?.text, selChip?.single, book?.language, user.learningLanguage]);

  const clearSelection = () => {
      window.getSelection()?.removeAllRanges();
      setSelChip(null);
  };

  const handleTextSelect = () => {
      const sel = window.getSelection();
      const card = textCardRef.current;
      const container = textContainerRef.current;
      if (!sel || !card || !container || sel.isCollapsed || sel.rangeCount === 0) {
          setSelChip(null);
          return;
      }
      const range = sel.getRangeAt(0);
      if (!container.contains(range.commonAncestorContainer)) {
          setSelChip(null);
          return;
      }
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (!text || text.length > 240) {
          setSelChip(null);
          return;
      }
      const rect = range.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      setSelChip({
          text,
          single: !/\s/.test(text) && text.length <= 32,
          x: Math.min(Math.max(rect.left - cardRect.left + rect.width / 2, 96), Math.max(96, cardRect.width - 96)),
          y: Math.max(44, rect.top - cardRect.top - 8),
      });
  };

  const handleSaveSelectedWord = async (word: string) => {
      const clean = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (!clean) return;
      const known = assistRef.current?.words.find(w => w.word.toLowerCase() === clean.toLowerCase());
      let meaning = known?.meaning ?? '';
      let partOfSpeech = known?.pos ?? '';
      // 当前页没有 AI 结果 / 没释义：先问词典（本地包 → 服务器），仍然没有才留空
      if (!meaning) {
          const hit = selGloss || await lookupWord(clean, book?.language || user.learningLanguage);
          if (hit) {
              meaning = hit.meaning;
              partOfSpeech = partOfSpeech || hit.pos;
          }
      }
      handleAddVocabulary({ word: clean, meaning, partOfSpeech });
      clearSelection();
  };

  const handleSaveSelectedSentence = (text: string) => {
      if (!book) return;
      saveSentence({
          text,
          language: book.language,
          bookId: book.id,
          bookTitle: book.title,
          page: bookPage,
      });
      setCollectRev(v => v + 1);
      clearSelection();
  };


  // --- Content & Game Logic ---

  // AI 生成的打字内容自动入「打字库」，省 token 且可重复练习
  const persistGenerated = (data: TypingContent, cefr: CEFRLevel, source: 'stage' | 'practice') => {
    try {
      const item: TypingLibraryItem = {
        id: generateId(),
        language: user.learningLanguage,
        cefr,
        topic: data.topic || '打字练习',
        source,
        text: data.text,
        translation: data.translation,
        phoneticGuide: data.phoneticGuide || '',
        keyVocabulary: data.keyVocabulary || [],
        createdAt: Date.now(),
        practiceCount: 0,
      };
      setTypingLib(saveTypingLibraryItem(item));
    } catch {
      /* 入库失败不影响本次练习 */
    }
  };

  const fetchStageContent = async (stage: typeof TYPING_STAGES[0]) => {
      stopAudio();
      setIsLoading(true);
      setErrorMsg(null);
      setInputValue('');
      setStartTime(null);
      setWpm(0);
      setFinished(false);
      setPassedStage(false);
      setActiveStage(stage);
      setIsAISource(true); // MARK AS AI SOURCE

      try {
          // Extra instructions for the AI based on stage type
          const instructions = stage.isBoss 
            ? "Create a challenging, dense paragraph with complex sentence structures. Focus on accuracy."
            : `Create a text focusing on ${stage.description}. Keep difficulty consistent with ${stage.cefr}.`;
          
          const data = await generateTypingContent(user.learningLanguage, user.nativeLanguage, stage.cefr, stage.title, instructions);
          setContent(data);
          persistGenerated(data, stage.cefr, 'stage');
          setTimeout(() => inputRef.current?.focus(), 100);
      } catch (error) {
          console.error(error);
          setErrorMsg("内容生成失败，服务器可能繁忙，请重试。");
          setContent(null);
      } finally {
          setIsLoading(false);
      }
  };

  const fetchPracticeContent = async (topic: string) => {
      stopAudio();
      setIsLoading(true);
      setErrorMsg(null);
      setInputValue('');
      setStartTime(null);
      setWpm(0);
      setFinished(false);
      setPassedStage(false);
      setActiveStage(null);
      setIsAISource(true); // MARK AS AI SOURCE

      try {
          const currentLevel = user.progress[user.learningLanguage]?.cefrLevel || CEFRLevel.A1;
          const data = await generateTypingContent(user.learningLanguage, user.nativeLanguage, currentLevel, topic);
          setContent(data);
          persistGenerated(data, currentLevel, 'practice');
          setTimeout(() => inputRef.current?.focus(), 100);
      } catch (error) {
          console.error(error);
          setErrorMsg("内容生成失败，请检查网络连接。");
          setContent(null);
      } finally {
          setIsLoading(false);
      }
  };

  // 从打字库载入一条已生成内容重练（不调 AI，省 token）
  const loadFromTypingLibrary = (item: TypingLibraryItem) => {
      stopAudio();
      setIsLoading(false);
      setErrorMsg(null);
      setInputValue('');
      setStartTime(null);
      setWpm(0);
      setFinished(false);
      setPassedStage(false);
      setActiveStage(null);
      setIsAISource(false); // 重练不重复写通用记忆库
      setContent({
        text: item.text.trim(),
        topic: item.topic,
        phoneticGuide: item.phoneticGuide,
        translation: (item.translation ?? '').trim(),
        keyVocabulary: item.keyVocabulary,
      });
      setTypingLib(touchTypingLibraryItem(item.id, item.language));
      setTimeout(() => inputRef.current?.focus(), 100);
  };

  // 书架分页模式：加载某一页
  const loadBookPage = (pageIdx: number) => {
      if (!book) return;
      const page = book.pages[pageIdx];
      if (page == null) return;
      stopAudio();
      setIsLoading(false);
      setErrorMsg(null);
      setInputValue('');
      setStartTime(null);
      setWpm(0);
      setFinished(false);
      setPassedStage(false);
      setActiveStage(null);
      setIsAISource(false);
      setAccuracy(100);
      setContent({
        text: page,
        topic: book.title,
        phoneticGuide: '',
        translation: '',
        keyVocabulary: [],
      });
      setBookPage(pageIdx);
      updateBookProgress(book.id, pageIdx);
      setTimeout(() => inputRef.current?.focus(), 100);
  };

  // Manual Save Function
  const handleManualSave = () => {
    if (!content) return;
    
    // Build notes string from context
    const notesParts = [];
    if (content.translation) {
        notesParts.push(`[Translation]\n${content.translation}`);
    }
    if (content.phoneticGuide) {
        notesParts.push(`[Phonetic Guide]\n${content.phoneticGuide}`);
    }

    const newItem: UserContent = {
      id: generateId(),
      title: content.topic || '打字练习',
      content: content.text,
      notes: notesParts.join('\n\n'), // Persist translation/phonetics here
      language: user.learningLanguage,
      createdAt: Date.now()
    };
    
    saveLibraryItem(newItem);
    setSavedToLibrary(true);
  };

  // Handle Initial Data or Clean Start
  useEffect(() => {
    if (initialData) {
        stopAudio();
        // Use provided content (e.g. from Library)
        // Try to parse translation/phonetics from notes if available
        const parsed = initialData.notes ? parseNotes(initialData.notes) : { translation: linkedEnglish ? "Translation unavailable for this passage." : "自定义记忆库内容", phoneticGuide: "" };

        setContent({
            text: initialData.text,
            topic: initialData.title,
            translation: parsed.translation,
            phoneticGuide: parsed.phoneticGuide, 
            keyVocabulary: []
        });
        setActiveStage(null); 
        setActiveTab('memory');
        setIsAISource(false); // LOADED FROM LIBRARY, NOT AI SOURCE
        setInputValue('');
        setStartTime(null);
        setWpm(0);
        setFinished(false);
        setTimeout(() => inputRef.current?.focus(), 100);
    } else {
        // Reset if we switch back to generic mode without data
        stopAudio();
        setContent(null);
        setInputValue('');
        setFinished(false);
    }
  }, [initialData]);

  // 书架分页模式：book 变化（打开一本书）时加载起始页
  useEffect(() => {
      if (book) {
          loadBookPage(book.currentPage || 0);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.id]);

  const handleInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (finished) return;
    const val = onLinkedResult ? e.target.value.slice(0, visibleLength) : e.target.value;
    if (!startTime) setStartTime(Date.now());

    if (linkedInput) linkedInput.onChange(val);
    else setInputValue(val);

    // 实时准确率：用户输入不含 \n，与目标文本的「可见字符」逐字比对
    // （目标文本含 \n\n 段落分隔，需要剔除 \n 再比对，否则会错位）
    const target = content?.text || '';
    const visibleTarget = target.replace(/\n/g, '');
    if (!linkedInput) setAccuracy(typingAccuracy(visibleTarget, val));

    if (startTime) {
      const timeElapsed = (Date.now() - startTime) / 60000;
      const wordsTyped = val.length / 5;
      setWpm(Math.round(wordsTyped / timeElapsed) || 0);
    }

    // 非阻塞：输入到达可见字符末尾即结算（与 TypeLit 一致）
    if (content && visibleTarget && val.length >= visibleTarget.length) {
        finishDrill(val);
    }
  };

  const finishDrill = (typed: string) => {
      setFinished(true);

      const length = typed.length;
      const timeElapsed = startTime ? (Date.now() - startTime) / 60000 : 0;
      const liveWpm = timeElapsed > 0 ? Math.round((length / 5) / timeElapsed) : 0;
      setWpm(liveWpm);

      const baseXP = 20;
      const lengthXP = Math.floor(length / 5);
      const speedBonus = liveWpm > 40 ? 10 : 0;
      const totalXP = baseXP + lengthXP + speedBonus;

      // 最终准确率：以结算时输入文本与目标文本的「可见字符」逐字比对为准
      // （含段落分隔的文本需要剔除 \n，否则用户在段末会算错）
      const target = content?.text || '';
      const visibleTarget = target.replace(/\n/g, '');
      const finalLen = Math.min(length, visibleTarget.length);
      let correct = 0;
      for (let i = 0; i < finalLen; i++) {
        if (typed[i] === visibleTarget[i]) correct++;
      }
      const finalAccuracy = visibleTarget.length > 0
        ? Math.max(0, Math.min(100, Math.round((correct / visibleTarget.length) * 100)))
        : 100;
      setAccuracy(finalAccuracy);

      if (onLinkedResult) {
        onLinkedResult(typed);
        return;
      }

      let stagePassed = false;
      // Check pass criteria if in Adventure Mode
      if (activeStage) {
          if (liveWpm >= activeStage.minWpm) {
              stagePassed = true;
              setPassedStage(true);
          }
      } else {
          stagePassed = true; // Custom/Practice/Memory bank always "Passes" just for XP
      }

      // ** AUTO-SAVE TO MEMORY BANK **
      // Use explicit isAISource flag for reliability
      if (content && content.text && isAISource) {
          handleManualSave(); // Use same logic
      }

      const { user: updatedUser } = addActivity(
          user,
          'typing',
          user.learningLanguage,
          totalXP,
          activeStage ? `Stage ${activeStage.id + 1}: ${activeStage.title}` : `Drill: ${content?.topic}`,
          {
              wpm: liveWpm,
              accuracy: finalAccuracy,
              wordCount: Math.floor(length / 5),
              stageId: activeStage?.id,
              passed: stagePassed
          }
      );
      onComplete(updatedUser);
  };

  const handleUseLibraryItem = (item: UserContent) => {
      stopAudio();
      // Parse notes to get back translation/phonetic guide
      const parsed = parseNotes(item.notes);

      setContent({
            text: item.content,
            topic: item.title,
            translation: parsed.translation,
            phoneticGuide: parsed.phoneticGuide, 
            keyVocabulary: []
        });
        setActiveStage(null);
        setIsAISource(false); // Explicitly NOT AI
        setInputValue('');
        setStartTime(null);
        setWpm(0);
        setFinished(false);
        setTimeout(() => inputRef.current?.focus(), 100);
  };

  // 五十音专项：纯静态内容，不走 AI、不需要 Key。
  // 复用现有打字引擎（setContent + activeStage=null + isAISource=false），
  // 完成时照常发 XP，但不会把练习文本误存进记忆库。
  const startKanaDrill = (id: string) => {
      const data = buildKanaContent(id);
      if (!data) return;
      stopAudio();
      setContent(data);
      setActiveStage(null);
      setIsAISource(false);
      setIsLoading(false);
      setErrorMsg(null);
      // 五十音是专项练习而非硬核闯关：切到 practice 让罗马字提示 / 译文可见
      setActiveTab('practice');
      setInputValue('');
      setStartTime(null);
      setWpm(0);
      setFinished(false);
      setPassedStage(false);
      setSavedToLibrary(false);
      setAddedVocabWords(new Set());
      setTimeout(() => inputRef.current?.focus(), 100);
  };

  // 从每日任务「开始」直达对应五十音关卡
  useEffect(() => {
      if (initialKana) startKanaDrill(initialKana);
      // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialKana]);

  // 渲染单个 text token（不含 \n）：run 合并 + RunSpan 记忆化 + 非阻塞错字逐字渲染。
  // offset = 该 token 在「可见字符」中的全局起始索引（不含 \n），与 inputValue 索引对齐。
  // cursorHere / localPos = 光标是否在本 token 及其局部位置（localPos === text.length 表示末尾空光标）。
  const renderSegment = (
    text: string,
    offset: number,
    globalLen: number,
    showCursor: boolean,
    cursorHere: boolean,
    localPos: number,
    segIdx: number
  ): React.ReactNode[] => {
    const nodes: React.ReactNode[] = [];
    let runStart = 0;
    let runStatus: 'correct' | 'wrong' | 'untyped' | null = null;

    const pushRun = (end: number) => {
      if (runStatus === null) return;
      const chunk = text.slice(runStart, end);
      if (chunk) {
        nodes.push(
          <RunSpan
            key={runStatus === 'untyped' ? `s${segIdx}-untyped` : `s${segIdx}-${runStatus}-${offset + runStart}`}
            text={chunk}
            status={runStatus}
          />
        );
      }
      runStart = end;
    };

    for (let idx = 0; idx < text.length; idx++) {
      if (cursorHere && idx === localPos) {
        pushRun(idx);
        // 当前字符单独渲染（ref 锚点），由覆盖层绝对定位在其上，实现平滑滑动
        nodes.push(
          <span
            key="cursor-char"
            ref={currentCharRef}
            className="text-body"
          >
            {text[idx] === ' ' ? '\u00A0' : text[idx]}
          </span>
        );
        runStatus = null;
        runStart = idx + 1;
      }

      const visibleCharIdx = offset + idx;
      const status: 'correct' | 'wrong' | 'untyped' =
        visibleCharIdx < globalLen
          ? inputValue[visibleCharIdx] === text[idx]
            ? 'correct'
            : 'wrong'
          : 'untyped';

      if (status === 'wrong') {
        pushRun(idx);
        runStatus = null;
        runStart = idx + 1;
        const wrongChar = inputValue[visibleCharIdx] ?? text[idx];
        // 打错的是空白 / 零宽字符时保留原字：否则原字位置被替换成一片空白，
        // 看起来就像「字没了」（日语输入法按空格是在确认候选词，很容易打出这种错字）
        const wrongIsBlank = wrongChar.length === 0 || /^[\s\u0000-\u001F\u200B-\u200F\uFEFF]$/.test(wrongChar);
        nodes.push(
          <span
            key={`s${segIdx}-w-${offset + idx}`}
            className="text-red-400 underline decoration-red-500/70 decoration-wavy underline-offset-4"
          >
            {wrongIsBlank ? (text[idx] === ' ' ? '\u00A0' : text[idx]) : wrongChar}
          </span>
        );
      } else if (runStatus !== status) {
        pushRun(idx);
        runStatus = status;
      }
    }

    // 末尾空光标（localPos === text.length）：竖条锚点，提示"从这里继续"
    if (cursorHere && localPos === text.length) {
      pushRun(text.length);
      nodes.push(
        <span
          key="cursor-char"
          ref={currentCharRef}
          className="inline-block w-0.5 h-[1.1em] align-middle"
        />
      );
    } else {
      pushRun(text.length);
    }

    return nodes;
  };

  const renderText = () => {
    if (!content || !content.text) return null;
    const rawText = content.text;
    const len = inputValue.length;
    const showCursor = !finished;

    // 平滑光标覆盖层：absolute 定位 + transform 过渡，滑到下一个字符（两种排版共用）
    const cursorOverlay = showCursor && cursorPos ? (
      <div
        className="absolute left-0 top-0 rounded-[3px] bg-secondary/30 ring-1 ring-secondary/70 shadow-[0_0_8px_rgba(139,92,246,0.45)] pointer-events-none z-0"
        style={{
          transform: `translate(${cursorPos.x}px, ${cursorPos.y}px)`,
          width: cursorPos.w,
          height: cursorPos.h,
          transition: 'transform 70ms ease-out, width 70ms ease-out, height 70ms ease-out',
        }}
      />
    ) : null;

    const tokens = tokenizeText(rawText);

    // 逐行注音模式：注音行数 === 正文行数 → 一行一块，罗马音贴在对应正文行的正上方。
    // 每行直接交给 renderSegment（块级换行代替 <br>），可见字符索引算法与下面完全一致。
    const lineGuides = splitLineGuides(rawText, content.phoneticGuide || '');
    const showGuideHere = showPhonetic && !isStrictMode && !LATIN_SCRIPT_LANGUAGES.has(user.learningLanguage);
    if (lineGuides) {
      const lines = rawText.split('\n');
      let offset = 0;
      const nodes: React.ReactNode[] = [];
      lines.forEach((line, lineIdx) => {
        const start = offset;
        const end = start + line.length;
        const isLast = lineIdx === lines.length - 1;
        let cursorHere = false;
        let localPos = 0;
        if (showCursor && len >= start && len < end) {
          cursorHere = true;
          localPos = len - start;
        } else if (showCursor && isLast && len === end) {
          // 全部输完：光标停在最后一行末尾
          cursorHere = true;
          localPos = line.length;
        }
        const guide = lineGuides[lineIdx];
        nodes.push(
          <div key={`line-${lineIdx}`} className={line ? 'pb-2' : 'h-3'}>
            {line && showGuideHere && guide && (
              <div className="font-sans font-normal text-xs md:text-sm leading-tight tracking-normal text-secondary/75 select-none">
                {guide}
              </div>
            )}
            <div>{renderSegment(line, start, len, showCursor, cursorHere, localPos, lineIdx)}</div>
          </div>
        );
        offset = end;
      });

      return (
        <div
          ref={textContentRef}
          className="relative font-literata font-bold text-lg md:text-xl lg:text-2xl leading-loose tracking-[0.075em] text-gray-200"
        >
          {nodes}
          {cursorOverlay}
        </div>
      );
    }

    // 第一遍：计算总可见长度 + 定位光标所在 text token
    let visibleIdx = 0;
    let totalVisible = 0;
    let cursorSegIndex = -1;
    let cursorLocalPos = -1;

    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
      const tk = tokens[tIdx];
      if (tk.type !== 'text') continue;
      const start = visibleIdx;
      const end = start + (tk.content?.length ?? 0);
      if (showCursor && cursorSegIndex === -1 && len >= start && len < end) {
        cursorSegIndex = tIdx;
        cursorLocalPos = len - start;
      }
      visibleIdx = end;
    }
    totalVisible = visibleIdx;

    // 全部输入完（len === totalVisible）：光标放在最后一个 text token 末尾
    if (showCursor && cursorSegIndex === -1 && totalVisible > 0) {
      for (let tIdx = tokens.length - 1; tIdx >= 0; tIdx--) {
        if (tokens[tIdx].type === 'text') {
          cursorSegIndex = tIdx;
          cursorLocalPos = (tokens[tIdx].content ?? '').length;
          break;
        }
      }
    }

    // 第二遍：渲染 tokens
    const nodes: React.ReactNode[] = [];
    visibleIdx = 0;
    let segCounter = 0;

    tokens.forEach((tk, tIdx) => {
      if (tk.type === 'para') {
        nodes.push(<div key={`para-${tIdx}`} className="h-6 w-full" />);
      } else if (tk.type === 'break') {
        nodes.push(<br key={`br-${tIdx}`} />);
      } else {
        const content = tk.content ?? '';
        const offset = visibleIdx;
        const cursorHere = showCursor && tIdx === cursorSegIndex;
        const localPos = cursorHere ? cursorLocalPos : 0;
        nodes.push(...renderSegment(content, offset, len, showCursor, cursorHere, localPos, segCounter));
        visibleIdx += content.length;
        segCounter++;
      }
    });

    return (
      <div
        ref={textContentRef}
        className="relative font-literata font-bold text-lg md:text-xl lg:text-2xl leading-loose tracking-[0.075em] text-gray-200"
      >
        {nodes}
        {cursorOverlay}
      </div>
    );
  };

  // Level Map Component
  const renderStageMap = () => {
      const unlockedStage = user.progress[user.learningLanguage]?.maxUnlockedStage || 0;
      
      return (
          <div className="flex flex-col items-center pb-12">
              {/* 日语专属：五十音打字特训（静态内容，零 AI 依赖，新人第一天就能练） */}
              {user.learningLanguage === Language.Japanese && (
                  <div className="w-full max-w-lg mb-6 rounded-xl border border-neon/25 bg-neon/[0.06] p-4">
                      <div className="flex items-center gap-2 mb-1">
                          <Sparkles size={16} className="text-neon" />
                          <span className="text-sm font-bold text-white">五十音打字特训</span>
                          <span className="ml-auto text-[10px] font-medium text-faint">免 AI · 免 Key</span>
                      </div>
                      <p className="text-xs text-muted mb-3">
                          看假名，用罗马字输入法依次打出。下方关卡内容全部内置，没配模型也能练；专项练习会显示罗马字提示，不受闯关硬核模式限制。
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {KANA_DRILLS.map((d) => (
                              <button
                                  key={d.id}
                                  onClick={() => startKanaDrill(d.id)}
                                  title={d.hint}
                                  className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-2 text-left text-xs text-muted transition-colors hover:border-neon/40 hover:bg-white/10 hover:text-white"
                              >
                                  <div className="font-semibold truncate">{d.label}</div>
                                  <div className="mt-0.5 truncate text-[10px] text-faint">{d.romaji.length} 音</div>
                              </button>
                          ))}
                      </div>
                  </div>
              )}
              <div className="bg-surface-2/50 p-4 rounded-xl border border-line-strong mb-8 max-w-lg w-full text-center">
                  <div className="flex items-center justify-center gap-2 text-yellow-500 mb-2">
                      <ShieldAlert size={20} />
                      <span className="font-bold">硬核模式已开启</span>
                  </div>
                  <p className="text-sm text-muted">
                      在闯关模式下，所有提示（译文、音频、发音）都会关闭。
                      只能靠纯记忆和打字硬实力。
                  </p>
              </div>

              <div className="relative w-full max-w-lg space-y-8 mt-4">
                  {/* Vertical Line Connector：霓虹渐变光路 */}
                  <div className="absolute left-1/2 top-4 bottom-4 w-1 -translate-x-1/2 z-0 rounded-full bg-gradient-to-b from-neon/50 via-neon-2/30 to-transparent"></div>
                  
                  {TYPING_STAGES.map((stage, index) => {
                      const isUnlocked = index <= unlockedStage;
                      const isCompleted = index < unlockedStage;
                      const isCurrent = index === unlockedStage;
                      const isBoss = stage.isBoss;
                      
                      // Zig-zag offset
                      const offsetClass = index % 2 === 0 ? 'translate-x-0' : (index % 4 === 1 ? 'translate-x-12' : '-translate-x-12');

                      return (
                          <div key={stage.id} className={`relative z-10 flex justify-center transition-transform hover:z-30 focus-within:z-30 ${offsetClass}`}>
                              <button
                                  onClick={() => isUnlocked && fetchStageContent(stage)}
                                  disabled={!isUnlocked}
                                  className={`
                                      group relative flex items-center justify-center rounded-full border-b-4 transition-all duration-200
                                      ${isBoss ? 'w-24 h-24' : 'w-20 h-20'}
                                      ${isCompleted
                                          ? 'bg-gradient-to-br from-green-500 to-emerald-600 border-green-700 text-white shadow-[0_0_18px_rgba(74,222,128,0.45)]'
                                          : isCurrent
                                              ? 'bg-gradient-to-br from-neon to-neon-2 border-purple-700 text-white animate-bounce-slight shadow-[0_0_26px_rgba(139,92,246,0.75)]'
                                              : 'bg-surface-3/70 border-line text-muted cursor-not-allowed grayscale'
                                      }
                                  `}
                              >
                                  <span className="text-3xl filter drop-shadow-md">{stage.icon}</span>
                                  
                                  {isCompleted && (
                                      // 放右上角：右下角会压住下方的提示卡片（A1 / WPM 那行）
                                      <div className="absolute -top-1 -right-1 z-10 bg-yellow-400 text-yellow-900 p-1 rounded-full shadow-sm">
                                          <Star size={14} fill="currentColor" />
                                      </div>
                                  )}
                                  
                                  {/* Tooltip Card */}
                                  <div className={`
                                      absolute top-full mt-3 glass-panel rounded-xl p-3 w-48 text-center shadow-glow-neon opacity-0 scale-95 pointer-events-none transition-all
                                      group-hover:opacity-100 group-hover:scale-100 group-hover:z-50
                                  `}>
                                      <div className="font-bold text-white text-sm mb-1">{stage.title}</div>
                                      <div className="text-xs text-muted mb-2">{stage.description}</div>
                                      <div className="flex justify-center gap-2 text-[10px] font-mono uppercase bg-surface/50 p-1 rounded">
                                          <span className="text-violet-300">{stage.cefr}</span>
                                          <span className="text-cyan-300">{stage.minWpm} WPM</span>
                                      </div>
                                  </div>
                              </button>
                          </div>
                      );
                  })}
              </div>
          </div>
      );
  };

  // --- Strict Mode Logic ---
  const isStrictMode = activeTab === 'campaign';

  // 书籍模式（阅读工作台）：左栏放配套视频 + 意群/难词，右栏是正文。
  // 只在「正在读书页」时生效；设置页/关卡模式保持原单栏布局。
  const bookMode = !!book && !!content && !isLoading;

  return (
    <div className={`mx-auto space-y-6 ${bookMode ? 'max-w-none' : 'max-w-4xl'}`}>
      
      {/* HEADER CONTROLS (Only visible when drilling) */}
      {content && (
        <div className="glass-panel p-4 rounded-xl animate-in slide-in-from-top-4 space-y-4 shadow-card">
            {/* 书架分页导航（仅 book 模式） */}
            {book && (
                <div className="flex items-center justify-between gap-3 pb-3 border-b border-line/60">
                    <button
                        onClick={() => loadBookPage(Math.max(0, bookPage - 1))}
                        disabled={bookPage === 0}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-surface-2/70 hover:bg-surface-3 text-sm font-medium text-gray-200 disabled:opacity-40 disabled:cursor-not-allowed transition"
                    >
                        <ChevronLeft size={16} /> 上一页
                    </button>
                    <div className="text-center">
                        <div className="text-sm font-bold text-white">Page {bookPage + 1} / {book.pages.length}</div>
                        <div className="text-[11px] text-muted">{book.title}</div>
                    </div>
                    <button
                        onClick={() => loadBookPage(Math.min(book.pages.length - 1, bookPage + 1))}
                        disabled={bookPage === book.pages.length - 1}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-surface-2/70 hover:bg-surface-3 text-sm font-medium text-gray-200 disabled:opacity-40 disabled:cursor-not-allowed transition"
                    >
                        下一页 <ChevronRight size={16} />
                    </button>
                </div>
            )}

            {/* 标题 / 等级 / 统计 / 退出 */}
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                    <span className="px-3 py-1 rounded-full bg-neon/15 text-violet-300 text-sm font-bold border border-neon/30 shadow-glow-sm shrink-0">
                        {book ? '阅读' : activeStage ? activeStage.cefr : (linkedEnglish ? "Practice" : "练习")}
                    </span>
                    <div className="min-w-0">
                        <h2 className="text-sm md:text-base font-bold text-white truncate">{content.topic}</h2>
                        <p className="text-xs text-muted">
                            {inputValue.length}/{visibleLength} {linkedEnglish ? 'characters' : '字符'} · {Math.min(100, Math.round((inputValue.length / Math.max(1, visibleLength)) * 100))}%
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-2 md:gap-3">
                    <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-surface-2/50 rounded-lg border border-line-strong">
                        <span className="text-xs text-muted">WPM</span>
                        <span className="text-base md:text-lg font-bold text-white tabular-nums">{wpm}</span>
                    </div>
                    <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-surface-2/50 rounded-lg border border-line-strong">
                        <span className="text-xs text-muted">{linkedEnglish ? "Accuracy" : "准确率"}</span>
                        <span className="text-base md:text-lg font-bold text-white tabular-nums">{accuracy}%</span>
                    </div>
                    {book && (
                      <button
                        onClick={toggleRail}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-surface-3 hover:bg-surface-3 text-white rounded-lg transition-colors text-sm font-medium"
                        title={railCollapsed ? '显示右侧面板' : '收起右侧面板'}
                      >
                        {railCollapsed ? <Eye size={14} /> : <EyeOff size={14} />}
                        <span className="hidden sm:inline">{railCollapsed ? '面板' : '收起'}</span>
                      </button>
                    )}
                    {!onLinkedResult && <button
                        onClick={() => { if (book) { onExitBook?.(); } else { setContent(null); } }}
                        disabled={isLoading}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-surface-3 hover:bg-surface-3 text-white rounded-lg transition-colors text-sm font-medium"
                    >
                        <RefreshCw size={14} className={isLoading ? "animate-spin" : ""} />
                        退出
                    </button>}
                </div>
            </div>

            {/* 进度条：霓虹流光 */}
            <div className="h-1.5 w-full bg-surface-2/70 rounded-full overflow-hidden">
                <div
                    className="h-full xp-bar rounded-full transition-all duration-200"
                    style={{ width: `${Math.min(100, (inputValue.length / Math.max(1, visibleLength)) * 100)}%` }}
                />
            </div>

            {/* 功能按钮 */}
            <div className="flex flex-wrap items-center gap-2">
                {!isStrictMode && (
                    <>
                        <div className="flex items-center gap-1 bg-surface-2/50 rounded-lg p-1 border border-line-strong">
                            <button
                                onClick={togglePlayback}
                                disabled={!content}
                                className={`p-2 rounded-md transition-colors flex items-center gap-1.5 text-sm ${isSpeaking ? 'bg-green-500/20 text-green-400' : 'hover:bg-surface-3 text-gray-300'}`}
                                title={linkedEnglish ? "Play audio" : "播放音频"}
                            >
                                {isSpeaking ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                                <span className="hidden sm:inline text-xs">{linkedEnglish ? "Read aloud" : "朗读"}</span>
                            </button>
                            <button onClick={toggleSpeed} className="px-2 py-1 text-xs font-bold text-muted hover:text-white hover:bg-surface-3 rounded">
                                {playbackSpeed}x
                            </button>
                        </div>

                        <div className="flex items-center gap-1 bg-surface-2/50 rounded-lg p-1 border border-line-strong">
                            {!userAudioUrl ? (
                                <button onClick={isRecording ? stopRecording : startRecording} className={`p-2 rounded-md flex items-center gap-1.5 text-sm ${isRecording ? 'bg-red-500 text-white animate-pulse' : 'hover:bg-surface-3 text-gray-300'}`} title={linkedEnglish ? "Record your voice" : "录制你的声音"}>
                                    {isRecording ? <Square size={16} fill="currentColor" /> : <Mic size={16} />}
                                    <span className="hidden sm:inline text-xs">{isRecording ? (linkedEnglish ? "Recording" : "录音中") : (linkedEnglish ? "Record" : "录音")}</span>
                                </button>
                            ) : (
                                <>
                                    <button onClick={playUserRecording} className={`p-2 rounded-md ${isPlayingUser ? 'text-secondary' : 'text-gray-300'}`}><Ear size={16} /></button>
                                    <button onClick={deleteUserRecording} className="p-2 rounded-md text-muted hover:text-red-400"><Trash2 size={16} /></button>
                                </>
                            )}
                        </div>

                        <button
                            onClick={handleManualSave}
                            disabled={savedToLibrary}
                            className={`
                                flex items-center gap-1.5 px-3 py-2 rounded-lg transition-colors border font-medium text-sm
                                ${savedToLibrary 
                                    ? 'bg-green-500/20 text-green-400 border-green-500/50 cursor-default' 
                                    : 'bg-secondary/10 text-secondary border-secondary/30 hover:bg-secondary/20 hover:text-white'
                                }
                            `}
                            title={savedToLibrary ? (linkedEnglish ? "Saved to your library" : "内容已存入记忆库") : (linkedEnglish ? "Save to your library" : "保存到记忆库")}
                        >
                            {savedToLibrary ? <Check size={16} /> : <Bookmark size={16} />}
                            <span className="hidden sm:inline">{savedToLibrary ? (linkedEnglish ? "Saved" : "已保存") : (linkedEnglish ? "Save" : "保存")}</span>
                        </button>

                        {content?.phoneticGuide && !LATIN_SCRIPT_LANGUAGES.has(user.learningLanguage) && (
                            <button onClick={() => setShowPhonetic(!showPhonetic)} className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm ${showPhonetic ? 'bg-secondary/20 text-secondary' : 'text-muted hover:text-gray-200 hover:bg-surface-3'}`} title={linkedEnglish ? "Toggle pronunciation guide" : "切换发音指南"}><Keyboard size={16} /><span className="hidden sm:inline">注音</span></button>
                        )}
                        <button onClick={() => setShowTranslation(!showTranslation)} className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm ${showTranslation ? 'bg-blue-500/20 text-blue-400' : 'text-muted hover:text-gray-200 hover:bg-surface-3'}`} title={linkedEnglish ? "Toggle translation" : "切换译文"}><Eye size={16} /><span className="hidden sm:inline">{linkedEnglish ? "Translation" : "译文"}</span></button>
                    </>
                )}
                
                {isStrictMode && (
                    <div className="flex items-center gap-2 px-3 py-1.5 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-xs font-bold uppercase tracking-wider">
                        <Lock size={12} /> 硬核模式
                    </div>
                )}

                {/* TTS 复读播放器：首次点击「朗读」按钮后出现。
                   提供进度条 / A-B 区间循环 / 速度调节，自带按文本缓存。 */}
                {ttsPlayerVisible && content && (
                  <TtsAudioPlayer
                    ref={ttsPlayerRef}
                    text={content.text}
                    speed={playbackSpeed}
                    webSpeechLang={languageToSpeechLang(user.learningLanguage)}
                    english={linkedEnglish}
                    onPlayingChange={setIsSpeaking}
                  />
                )}
            </div>
        </div>
      )}

      {/* Main Content / Setup Area */}
      <div
        className={bookMode ? 'grid items-start gap-5' : 'relative'}
        style={bookMode && isWide ? { gridTemplateColumns: railCollapsed ? 'minmax(0,1fr)' : `minmax(0,1fr) ${railWidth}px` } : undefined}
      >
      {bookMode && book && content && !railCollapsed && (
        <div className="relative order-2 min-w-0">
          {/* 拖动分隔条调右栏宽度（宽度写进 localStorage） */}
          {isWide && (
            <div
              onMouseDown={handleRailResizeStart}
              className="absolute -left-3 top-0 hidden h-full w-1.5 cursor-col-resize rounded-full transition-colors hover:bg-neon/40 xl:block"
              title="拖动调整面板宽度"
            />
          )}
          <ReadingStudioPanel
            book={book}
            pageIndex={bookPage}
            text={content.text}
            nativeLanguage={user.nativeLanguage}
            cefrLevel={activeStage?.cefr || 'B1'}
            addedWords={addedVocabWords}
            collectRev={collectRev}
            onAssist={(a) => { assistRef.current = a; }}
            onAddWord={handleAddVocabulary}
          />
        </div>
      )}
      <div className={`min-w-0 ${bookMode ? 'order-1' : 'relative'}`}>
      
      {isLoading ? (
          <div className="glass-panel rounded-2xl p-12 shadow-card min-h-[300px] flex items-center justify-center flex-col gap-4">
             <div className="w-12 h-12 border-4 border-neon border-t-transparent rounded-full animate-spin shadow-glow-neon"></div>
             <p className="text-muted animate-pulse">正在生成专属练习……</p>
             {errorMsg && (
                 <div className="mt-4 p-3 bg-red-900/20 border border-red-800 text-red-300 rounded-lg text-sm max-w-sm text-center">
                     {errorMsg}
                     <button onClick={() => fetchPracticeContent('random')} className="block mx-auto mt-2 text-xs underline hover:text-white">重试</button>
                 </div>
             )}
          </div>
        ) : !content ? (
            // Setup Screen
            <div className="glass-panel rounded-2xl p-4 md:p-8 shadow-card min-h-[400px]">
                 <div className="text-center mb-8">
                     <h3 className="text-2xl font-bold mb-2 neon-text">打字闯关</h3>
                     <p className="text-muted">选择一种模式开始训练。</p>
                 </div>

                 {/* Mode Tabs */}
                 <div className="flex flex-wrap justify-center gap-4 mb-8">
                     <button
                        onClick={() => setActiveTab('campaign')}
                        className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold transition-all duration-200 ${activeTab === 'campaign' ? 'bg-gradient-to-r from-neon to-neon-2 text-white shadow-glow-neon scale-105' : 'bg-surface-2/70 text-muted hover:bg-surface-3 hover:text-white'}`}
                     >
                        <Swords size={18} /> 闯关 <span className="text-[10px] bg-black/30 px-1.5 py-0.5 rounded text-white/70">硬核</span>
                     </button>
                     <button
                        onClick={() => setActiveTab('practice')}
                        className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold transition-all duration-200 ${activeTab === 'practice' ? 'bg-surface-3 text-white shadow-glow-sm border border-neon/40' : 'bg-surface-2/70 text-muted hover:bg-surface-3 hover:text-white'}`}
                     >
                        <LayoutGrid size={18} /> AI 练习
                     </button>
                    <button
                        onClick={() => setActiveTab('memory')}
                        className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold transition-all duration-200 ${activeTab === 'memory' ? 'bg-gradient-to-r from-neon to-neon-2 text-white shadow-glow-neon' : 'bg-surface-2/70 text-muted hover:bg-surface-3 hover:text-white'}`}
                    >
                        <BookIcon size={18} /> 记忆库
                    </button>
                    <button
                        onClick={() => setActiveTab('typinglib')}
                        className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold transition-all duration-200 ${activeTab === 'typinglib' ? 'bg-gradient-to-r from-neon to-neon-2 text-white shadow-glow-neon' : 'bg-surface-2/70 text-muted hover:bg-surface-3 hover:text-white'}`}
                    >
                        <Library size={18} /> 打字库
                    </button>
                 </div>

                 {/* Content Selection */}
                 {activeTab === 'campaign' && renderStageMap()}

                 {activeTab === 'practice' && (
                     <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 animate-in fade-in slide-in-from-bottom-2">
                         {DRILL_TOPICS.map(topic => (
                             <button
                                key={topic.id}
                                onClick={() => fetchPracticeContent(topic.label)}
                                className="flex flex-col items-center justify-center gap-2 p-4 bg-surface-2/50 hover:bg-surface-3/80 hover:scale-105 border border-white/[0.06] hover:border-neon/50 hover:shadow-glow-sm rounded-xl transition-all duration-200 group"
                             >
                                 <span className="text-3xl grayscale group-hover:grayscale-0 transition-all">{topic.icon}</span>
                                 <span className="text-sm font-medium text-gray-300 group-hover:text-white">{topic.label}</span>
                             </button>
                         ))}
                         {/* Random Button */}
                         <button
                            onClick={() => fetchPracticeContent('random daily topic')}
                            className="flex flex-col items-center justify-center gap-2 p-4 bg-gradient-to-br from-neon/15 to-neon-2/10 hover:brightness-125 border border-neon/25 hover:border-neon/60 hover:shadow-glow-neon rounded-xl transition-all duration-200"
                         >
                             <Sparkles size={32} className="text-yellow-400" />
                             <span className="text-sm font-bold text-white">随机来一个</span>
                         </button>
                     </div>
                 )}

                 {activeTab === 'memory' && (
                     <div className="space-y-3 animate-in fade-in slide-in-from-bottom-2">
                         {libraryItems.length === 0 ? (
                             <div className="text-center py-12 border-2 border-dashed border-line rounded-xl">
                                 <p className="text-muted mb-4">你的记忆库还是空的。</p>
                                 <div className="text-sm text-faint">完成 AI 练习或添加自己的内容，就能在这里复习。</div>
                             </div>
                         ) : (
                             <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                 {libraryItems.map(item => (
                                     <button
                                        key={item.id}
                                        onClick={() => handleUseLibraryItem(item)}
                                        className="text-left p-4 bg-surface-2/50 hover:bg-surface-3/80 border border-white/[0.06] hover:border-neon/45 hover:shadow-glow-sm rounded-xl transition-all duration-200 group"
                                     >
                                         <h4 className="font-bold text-gray-200 group-hover:text-white mb-1 truncate">{item.title}</h4>
                                         <p className="text-xs text-muted truncate">{item.content}</p>
                                     </button>
                                 ))}
                             </div>
                         )}
                     </div>
                 )}

                 {activeTab === 'typinglib' && (
                     <div className="space-y-3 animate-in fade-in slide-in-from-bottom-2">
                         {typingLib.length === 0 ? (
                             <div className="text-center py-12 border-2 border-dashed border-line rounded-xl">
                                 <p className="text-muted mb-4">你的打字库还是空的。</p>
                                 <div className="text-sm text-faint">完成「闯关」或「AI 练习」后，生成的打字内容会自动存到这里，可随时无 token 重练。</div>
                             </div>
                         ) : (
                             <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                 {typingLib.map(item => (
                                     <div
                                        key={item.id}
                                        className="p-4 bg-surface-2/50 hover:bg-surface-3/80 border border-white/[0.06] hover:border-neon/45 hover:shadow-glow-sm rounded-xl transition-all duration-200 group"
                                     >
                                         <div className="flex items-start justify-between gap-2 mb-1">
                                             <h4 className="font-bold text-gray-200 group-hover:text-white truncate">{item.topic}</h4>
                                             <span className="shrink-0 px-2 py-0.5 rounded-full bg-primary/20 text-primary text-[10px] font-bold border border-primary/30">{item.cefr}</span>
                                         </div>
                                         <p className="text-xs text-muted truncate mb-1">
                                             {item.source === 'stage' ? '关卡' : '练习'} · 已练 {item.practiceCount ?? 0} 次
                                         </p>
                                         <p className="text-xs text-muted/80 line-clamp-2 mb-3">{item.text}</p>
                                         <div className="flex items-center gap-2">
                                             <button
                                                onClick={() => loadFromTypingLibrary(item)}
                                                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-bold hover:brightness-110 transition"
                                             >
                                                <Repeat size={14} /> 重练
                                             </button>
                                             <button
                                                onClick={() => setTypingLib(deleteTypingLibraryItem(item.id, item.language))}
                                                className="p-1.5 rounded-lg text-muted hover:text-red-400 hover:bg-red-500/10 transition"
                                                title="删除"
                                             >
                                                <Trash2 size={14} />
                                             </button>
                                         </div>
                                     </div>
                                 ))}
                             </div>
                         )}
                     </div>
                 )}
            </div>
        ) : (
          <div
            ref={textCardRef}
            className="glass-panel rounded-2xl p-4 md:p-10 min-h-[260px] cursor-text relative shadow-card transition-shadow duration-500 focus-within:shadow-glow-neon focus-within:border-neon/25"
            onClick={() => inputRef.current?.focus()}
          >
            <div
              ref={textContainerRef}
              onMouseUp={handleTextSelect}
              onScroll={() => setSelChip(null)}
              className="relative z-10 max-h-[60vh] overflow-y-auto pr-3 pb-2 custom-scrollbar space-y-5"
            >
                {/* Phonetic / Input Hint — 仅非拉丁字母语言显示（英语等不需要罗马音辅助）。
                    逐行注音的内容由 renderText 贴在每行上方，这里不再重复显示整段 */}
                {content.phoneticGuide && showPhonetic && !isStrictMode && !LATIN_SCRIPT_LANGUAGES.has(user.learningLanguage)
                  && !splitLineGuides(content.text, content.phoneticGuide) && (
                    <div className="text-muted font-sans text-sm leading-relaxed select-none">
                        {content.phoneticGuide}
                    </div>
                )}

                {/* The Actual Text */}
                {renderText()}

                {/* Translation Overlay (if enabled) */}
                {showTranslation && !isStrictMode && (
                    <div className="pt-5 border-t border-line/60 text-blue-400/90 italic text-base md:text-lg animate-in fade-in">
                        {content.translation}
                    </div>
                )}
            </div>

            {/* Hidden Input：铺在文本下方接收输入与点击，不遮挡文本、不显示 caret */}
            <input
              ref={inputRef}
              type="text"
              className="absolute inset-0 opacity-0 cursor-text outline-none caret-transparent z-0"
              value={inputValue}
              onChange={handleInput}
              disabled={linkedInput?.disabled}
              aria-label={onLinkedResult ? (linkedEnglish ? "Type the source passage" : "输入原句") : undefined}
              autoFocus
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck="false"
            />

            {/* 划词 / 划句浮层：选中正文后浮在选区上方 */}
            {selChip && (
              <div
                className="absolute z-30 flex -translate-x-1/2 -translate-y-full flex-col gap-1 rounded-xl border border-white/10 bg-surface-3/95 p-1.5 shadow-2xl backdrop-blur"
                style={{ left: selChip.x, top: selChip.y }}
                onClick={(e) => e.stopPropagation()}
              >
                {selChip.single && selGloss && (
                  <div className="max-w-[260px] border-b border-white/10 pb-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-x-1.5 min-w-0">
                        <span className="text-xs font-bold text-white">{selGloss.word}</span>
                        {selGloss.phonetic && (
                          <span className="font-mono text-[10px] text-neon-2">
                            {selGloss.phonetic.startsWith('/') || /[ぁ-んァ-ヶ一-龯]/.test(selGloss.phonetic)
                              ? selGloss.phonetic
                              : `/${selGloss.phonetic}/`}
                          </span>
                        )}
                        {selGloss.pos && <span className="text-[10px] uppercase text-faint">{selGloss.pos}</span>}
                      </div>
                      <button
                        onClick={() => handleSpeakSelected(selGloss.word)}
                        className={`shrink-0 rounded-md p-1 transition ${speaking ? 'bg-neon/20 text-neon-2' : 'text-muted hover:bg-white/10 hover:text-white'}`}
                        title={linkedEnglish ? "Play pronunciation" : "听发音（按文字系统自动选语音）"}
                      >
                        <Volume2 size={13} className={speaking ? 'animate-pulse' : ''} />
                      </button>
                    </div>
                    <p className="mt-0.5 text-[11px] leading-snug text-gray-300 line-clamp-3">{selGloss.meaning}</p>
                  </div>
                )}
                <div className="flex items-center gap-1">
                  {selChip.single && !selGloss && (
                    <button
                      onClick={() => handleSpeakSelected(selChip.text)}
                      className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold border border-white/10 transition ${speaking ? 'bg-neon/20 text-neon-2' : 'bg-white/5 text-gray-200 hover:bg-white/10'}`}
                      title={linkedEnglish ? "Play pronunciation" : "听发音"}
                    >
                      <Volume2 size={12} className={speaking ? 'animate-pulse' : ''} /> {linkedEnglish ? 'Pronunciation' : '发音'}
                    </button>
                  )}
                  {selChip.single && (
                    <button
                      onClick={() => handleSaveSelectedWord(selChip.text)}
                      className="rounded-lg bg-primary px-2 py-1 text-[11px] font-bold text-white transition hover:brightness-110"
                    >
                      {linkedEnglish ? 'Save word' : '加入词库'}
                    </button>
                  )}
                  <button
                    onClick={() => handleSaveSelectedSentence(selChip.text)}
                    className="rounded-lg bg-neon px-2 py-1 text-[11px] font-bold text-white transition hover:bg-neon/80"
                  >
                    {linkedEnglish ? 'Save sentence' : '收藏句子'}
                  </button>
                  <button
                    onClick={clearSelection}
                    className="rounded-lg px-1.5 py-1 text-[11px] text-muted transition hover:text-white"
                    title={linkedEnglish ? "Cancel" : "取消"}
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        </div>
      </div>

      {/* Success State */}
      {finished && !onLinkedResult && (
        <div className="glass-panel border-green-400/30 shadow-[0_0_28px_-6px_rgba(74,222,128,0.5)] rounded-xl p-4 md:p-6 flex flex-col md:flex-row items-center justify-between gap-4 animate-in fade-in zoom-in duration-300">
            <div className="flex items-center gap-4">
                <div className="p-3 bg-gradient-to-br from-green-400 to-emerald-600 rounded-full text-dark shadow-[0_0_18px_rgba(74,222,128,0.7)] animate-[pop_0.45s_ease-out]">
                    {passedStage ? <Crown size={24} fill="currentColor" /> : <Zap size={24} fill="currentColor" />}
                </div>
                <div>
                    <h3 className="text-xl font-bold text-green-400">
                        {book ? `第 ${bookPage + 1} 页完成` : (activeStage ? (passedStage ? "关卡通过！" : "练习完成") : "练习已完成！")}
                    </h3>
                    <p className="text-green-300/70">
                        {savedToLibrary && isAISource ? "已获得经验并存入记忆库。" : "已获得经验，记忆已巩固。"}
                    </p>
                </div>
            </div>
            
            <div className="flex items-center gap-4">
                 <div className="flex flex-col items-center px-4 border-r border-green-800">
                     <span className="text-xs text-green-500/80 uppercase">准确率</span>
                     <span className="text-2xl font-bold text-white">
                         {accuracy}%
                     </span>
                 </div>
                 <div className="flex flex-col items-center px-4 border-r border-green-800">
                     <span className="text-xs text-green-500/80 uppercase">获得经验</span>
                     <span className="text-2xl font-bold text-white flex items-center gap-1">
                         <Star size={16} className="text-yellow-400" fill="currentColor" /> 
                         {20 + Math.floor(visibleLength/5) + (wpm > 40 ? 10 : 0)}
                     </span>
                 </div>
                 <button 
                    onClick={() => {
                        if (book) {
                            if (bookPage < book.pages.length - 1) {
                                loadBookPage(bookPage + 1);
                            } else {
                                updateBookProgress(book.id, book.pages.length); // 标记读完
                                onExitBook?.();
                            }
                        } else {
                            setContent(null);
                            setFinished(false);
                        }
                    }}
                    className="px-6 py-2 bg-green-600 hover:bg-green-500 text-white font-bold rounded-lg transition-colors flex items-center gap-2"
                >
                    {book ? (bookPage < book.pages.length - 1 ? <>下一页 <ChevronRight size={16} /></> : <>读完了 <BookOpen size={16} /></>) : <>下一个练习 <Play size={16} /></>}
                </button>
            </div>
        </div>
      )}

      {/* Vocabulary Cards */}
      {!isLoading && content && content.keyVocabulary?.length > 0 && !isStrictMode && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-8">
              {(content.keyVocabulary || []).map((item, idx) => (
                  <div key={idx} className="glass-panel p-4 rounded-xl transition-all duration-300 hover:border-neon/30 hover:shadow-glow-sm hover:-translate-y-0.5 group relative">
                      <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-2">
                            <BookOpen size={14} className="text-violet-300" />
                            <span className="text-xs text-muted uppercase font-semibold">{item.partOfSpeech}</span>
                          </div>
                          <button 
                             onClick={() => handleAddVocabulary(item)}
                             disabled={addedVocabWords.has(item.word)}
                             className={`text-muted hover:text-white transition-colors ${addedVocabWords.has(item.word) ? 'text-green-500 opacity-50 cursor-default' : ''}`}
                             title="加入词库"
                          >
                             {addedVocabWords.has(item.word) ? <Check size={16} /> : <Plus size={16} />}
                          </button>
                      </div>
                      <h4 className="text-lg font-bold text-white mb-1 group-hover:text-secondary transition-colors">{item.word}</h4>
                      <p className="text-sm text-muted">{item.meaning}</p>
                  </div>
              ))}
          </div>
      )}
    </div>
  );
};

export default TypingView;
