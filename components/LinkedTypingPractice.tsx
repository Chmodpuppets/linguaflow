import { useEffect, useMemo, useRef, useState } from 'react';
import { CEFRLevel, Language } from '../types';
import { createUserProfile } from '../services/storageService';
import TypingView from './TypingView';
import WritingView from './WritingView';
import VocabularyView from './VocabularyView';
import ConversationView, { type LinkedDialogueDraft } from './ConversationView';
import RewriteFeedbackPanel from './RewriteFeedbackPanel';
import AiConsentDialog from './AiConsentDialog';
import { fetchEdgeTtsUrl } from '../services/aiService';
import { defaultVoiceFor } from '../services/ttsVoices';
import './ReaderSentencePractice.css';

type TrainingResult = { accuracy: number; correct: number; total: number } | { wordCount: number } | { characterCount: number } | { turnCount: number };
type Practice = { title: string; text: string; practiceLanguage?: 'ja' | 'ko' | null; vocabularyPrompt?: string; vocabularyCount?: number; vocabularyAnswers?: string[]; dialoguePrompts?: string[]; answer: string | null; result: TrainingResult | null };
const ROOT = 'https://pathmora.cn';
const characterCount = (text: string, korean: boolean) => Array.from(
  (korean ? text.trim().replace(/\s+/g, ' ') : text.replace(/\r?\n/g, '')).normalize('NFC'),
).length;

export default function LinkedTypingPractice({ id, account, english = false }: { id: string; account: number; english?: boolean }) {
  const t = (zh: string, en: string) => english ? en : zh;
  const dictation = id.startsWith('linguaflow-dictation-');
  const writing = id.startsWith('linguaflow-writing-');
  const vocabulary = id.startsWith('linguaflow-vocabulary-');
  const dialogue = id.startsWith('linguaflow-dialogue-');
  const moduleName = dialogue ? 'dialogue' : vocabulary ? 'vocabulary' : writing ? 'writing' : dictation ? 'dictation' : 'typing';
  const url = ROOT + '/api/product-account/linguaflow-' + moduleName + '/' + encodeURIComponent(id);
  const pendingKey = 'pathmora:training-pending:' + account + ':' + id;
  const draftKey = 'pathmora:training-draft:' + account + ':' + id;
  const [textDraft, setTextDraft] = useState('');
  const [vocabularyDraft, setVocabularyDraft] = useState<string[]>([]);
  const [dialogueDraft, setDialogueDraft] = useState<LinkedDialogueDraft>({ replies: [], turn: 0 });
  const [draftRestored, setDraftRestored] = useState(false);
  const [practice, setPractice] = useState<Practice | null>(null);
  const practiceLanguage = practice?.practiceLanguage ?? 'en';
  const japanese = practiceLanguage === 'ja';
  const korean = practiceLanguage === 'ko';
  const characterTyping = moduleName === 'typing' && (japanese || korean);
  const [composing, setComposing] = useState(false);
  const [restored, setRestored] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<'load' | 'save' | 'login' | 'missing' | null>(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  const pending = useRef(false);
  const user = useMemo(() => createUserProfile('Pathmora', Language.Chinese, Language.English, CEFRLevel.B1), []);
  const initialData = useMemo(() => practice ? { title: practice.title, text: practice.text } : null, [practice]);
  const readerPracticeId = id.slice(('linguaflow-' + moduleName + '-').length, -11);
  const [voiceError, setVoiceError] = useState(false);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const onlineAudio = useRef<HTMLAudioElement | null>(null);
  const [onlineStatus, setOnlineStatus] = useState<'idle' | 'loading' | 'error'>('idle');

  async function playOnline() {
    if (!practice || onlineStatus === 'loading') return;
    setOnlineStatus('loading');
    try {
      const url = await fetchEdgeTtsUrl(practice.text, defaultVoiceFor(practiceLanguage));
      if (!mounted.current) return;
      if (!url) throw new Error('Online voice unavailable');
      onlineAudio.current?.pause();
      const audio = new Audio(url);
      onlineAudio.current = audio;
      audio.playbackRate = 0.9;
      await audio.play();
      if (mounted.current) setOnlineStatus('idle');
    } catch {
      if (mounted.current) setOnlineStatus('error');
    }
  }

  useEffect(() => () => {
    if (utterance.current) window.speechSynthesis.cancel();
    onlineAudio.current?.pause();
  }, []);

  function play() {
    if (!practice || !('speechSynthesis' in window)) {
      setVoiceError(true);
      return;
    }
    const voice = window.speechSynthesis.getVoices().find(item => item.localService
      && item.lang.toLowerCase().split(/[-_]/)[0] === practiceLanguage);
    if (!voice) {
      setVoiceError(true);
      return;
    }
    setVoiceError(false);
    const speech = new SpeechSynthesisUtterance(practice.text);
    speech.voice = voice;
    speech.lang = voice.lang;
    speech.rate = 0.9;
    speech.onend = () => { if (utterance.current === speech) utterance.current = null; };
    speech.onerror = event => {
      if (utterance.current !== speech) return;
      utterance.current = null;
      if (event.error !== 'interrupted' && event.error !== 'canceled') setVoiceError(true);
    };
    onlineAudio.current?.pause();
    window.speechSynthesis.cancel();
    utterance.current = speech;
    window.speechSynthesis.speak(speech);
  }
  const back = ROOT + '/?' + new URLSearchParams({ reader_practice: readerPracticeId, typing_result: id });
  const login = ROOT + '/?' + new URLSearchParams({ product_return: location.href });

  useEffect(() => {
    const controller = new AbortController();
    mounted.current = true;
    setError(null);
    fetch(url, { credentials: 'include', cache: 'no-store', signal: controller.signal, headers: { 'X-Pathmora-User': String(account) } })
      .then(async response => {
        if (controller.signal.aborted) return;
        if ([401, 403, 409].includes(response.status)) { setError('login'); return; }
        if (response.status === 404) { setError('missing'); return; }
        if (!response.ok) throw new Error('Practice load failed');
        const entry = await response.json() as Practice;
        if (controller.signal.aborted) return;
        setPractice(entry);
        try {
          if (entry.result) {
            sessionStorage.removeItem(pendingKey);
            sessionStorage.removeItem(draftKey);
            return;
          }
          const pendingAnswer = sessionStorage.getItem(pendingKey);
          if (pendingAnswer) {
            setAnswer(pendingAnswer);
            setRestored(true);
            setError('save');
            return;
          }
          const draft = sessionStorage.getItem(draftKey);
          if (!draft) return;
          if (!vocabulary && !dialogue && draft.length <= (writing ? 6000 : 2000)) {
            setTextDraft(draft);
            setDraftRestored(true);
          }
          if (vocabulary && entry.vocabularyCount) {
            const blanks: unknown = JSON.parse(draft);
            if (Array.isArray(blanks) && blanks.length === entry.vocabularyCount
              && blanks.every(value => typeof value === 'string' && value.length <= 160)) {
              setVocabularyDraft(blanks);
              setDraftRestored(true);
            }
          }
          if (dialogue && entry.dialoguePrompts?.length) {
            const restored = JSON.parse(draft) as Partial<LinkedDialogueDraft> | null;
            const size = entry.dialoguePrompts.length;
            if (Array.isArray(restored?.replies) && restored.replies.length <= size
              && restored.replies.every(reply => typeof reply === 'string' && reply.length <= 1000)
              && typeof restored.turn === 'number' && Number.isInteger(restored.turn)
              && restored.turn >= 0 && restored.turn < size) {
              setDialogueDraft({ replies: restored.replies, turn: restored.turn });
              setDraftRestored(true);
            }
          }
        } catch { /* The editor remains available if the browser storage is unavailable or the draft is malformed. */ }
      }).catch(() => { if (!controller.signal.aborted) setError('load'); });
    return () => { mounted.current = false; controller.abort(); };
  }, [account, attempt, dialogue, draftKey, pendingKey, url, vocabulary, writing]);

  function rememberDraft(value: string) {
    setDraftRestored(false);
    if (error === 'save') {
      setError(null);
      setAnswer(null);
    }
    try {
      sessionStorage.removeItem(pendingKey);
      if (value) sessionStorage.setItem(draftKey, value);
      else sessionStorage.removeItem(draftKey);
    } catch { /* The editor still works if storage is unavailable. */ }
  }

  function updateTextDraft(value: string) {
    setTextDraft(value);
    rememberDraft(value);
  }

  async function save(typed: string) {
    if (pending.current) return;
    pending.current = true;
    setAnswer(typed);
    try { sessionStorage.setItem(pendingKey, typed); } catch { /* Keep the answer in this page. */ }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(url, {
        method: 'PUT', credentials: 'include', signal: AbortSignal.timeout(12000),
        headers: { 'Content-Type': 'application/json', 'X-Pathmora-User': String(account) },
        body: JSON.stringify({ answer: typed }),
      });
      if (!mounted.current) return;
      if (response.status === 409 && (await response.clone().json().catch(() => null))?.code === 'TYPING_ALREADY_SUBMITTED') {
        setAttempt(value => value + 1);
        return;
      }
      if ([401, 403, 409].includes(response.status)) { setError('login'); return; }
      if (response.status === 404) { setError('missing'); return; }
      if (!response.ok) throw new Error('Practice save failed');
      const result = await response.json() as Pick<Practice, 'answer' | 'result' | 'vocabularyAnswers'> & { text?: string };
      try {
        sessionStorage.removeItem(pendingKey);
        sessionStorage.removeItem(draftKey);
      } catch { /* The server has confirmed the result. */ }
      if (mounted.current) setPractice(current => current && ({ ...current, ...result }));
    } catch {
      if (mounted.current) setError('save');
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  const showEditor = !restored && practice && !practice.result ? practice : null;
  const targetLength = characterTyping && practice ? characterCount(practice.text, korean) : 0;
  const draftLength = characterTyping ? characterCount(textDraft, korean) : 0;
  const typingReady = targetLength > 0 && draftLength === targetLength && !composing && !saving && error !== 'login';
  const dictationReady = Boolean(textDraft.trim()) && !composing && !saving && error !== 'login'
    && (practiceLanguage === 'en' || /[^\p{P}\s]/u.test(textDraft));

  return <main className="mx-auto max-w-5xl space-y-4 px-4 py-6 text-white">
    {moduleName === 'typing' && !characterTyping && <AiConsentDialog english={english} />}
    <a className="inline-block py-3 text-violet-300" href={back}>{t('返回 Pathmora 查看计划', 'Back to your Pathmora plan')}</a>
    <h1 className="text-2xl font-semibold">{dialogue ? (japanese ? t('日语情景对答', 'Guided Japanese dialogue') : korean ? t('韩语情景对答', 'Guided Korean dialogue') : t('三轮引导对话', 'Guided dialogue')) : vocabulary ? (japanese ? t('日语词汇回忆', 'Japanese vocabulary recall') : korean ? t('韩语词汇回忆', 'Korean vocabulary recall') : t('原句词汇练习', 'Vocabulary recall')) : writing
      ? (japanese ? t('日语短文写作', 'Japanese short writing') : korean ? t('韩语短文写作', 'Korean short writing') : t('原句扩写训练', 'Short writing practice')) : dictation
      ? (japanese ? t('日语原文听写', 'Japanese dictation') : korean ? t('韩语原文听写', 'Korean dictation') : t('原句听写训练', 'Dictation practice'))
      : characterTyping ? (korean ? t('韩语原文打字', 'Korean passage typing') : t('日语原文打字', 'Japanese passage typing')) : t('原句打字训练', 'Typing practice')}</h1>
    {!practice && !error && <p role="status">{t('正在读取 Pathmora 任务…', 'Loading your Pathmora task…')}</p>}
    {showEditor && draftRestored && error !== 'login' && <p role="status" className="text-sm text-muted">
      {t('已恢复此标签页的草稿。', 'Your draft in this tab was restored.')}
    </p>}
    {moduleName === 'typing' && !characterTyping && showEditor && initialData && <TypingView user={user} initialData={initialData} linkedEnglish={english}
      onComplete={() => {}} onLinkedResult={text => void save(text)}
      linkedInput={{ value: textDraft, disabled: saving || error === 'login', onChange: updateTextDraft }} />}
    {characterTyping && showEditor && <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (typingReady) void save(textDraft);
    }}>
      <blockquote lang={practiceLanguage} className="whitespace-pre-wrap break-words rounded-lg border border-line p-4 text-gray-200">{showEditor.text}</blockquote>
      <label className="block space-y-2">
        <span>{korean ? t('输入韩语原文', 'Type the Korean passage') : t('输入日语原文', 'Type the Japanese passage')}</span>
        <textarea value={textDraft} rows={5} maxLength={2000} lang={practiceLanguage} spellCheck={false} autoCorrect="off"
          onCompositionStart={() => setComposing(true)} onCompositionEnd={event => {
            setComposing(false);
            updateTextDraft(event.currentTarget.value);
          }}
          onChange={event => updateTextDraft(event.target.value)}
          disabled={saving || error === 'login'} aria-describedby="character-typing-help"
          className="block w-full rounded-lg border border-line bg-surface-2 p-3 text-white" />
      </label>
      <p id="character-typing-help" className="text-sm text-muted">
        {t('用输入法确认文字，输入与原文相同的字符数后提交。', 'Confirm your input and match the passage length before submitting.')}
        {' '}{draftLength}/{targetLength}
      </p>
      <button type="submit" disabled={!typingReady} className="min-h-11 rounded-lg bg-violet-600 px-4 disabled:opacity-50">
        {korean ? t('提交韩语打字', 'Submit Korean typing') : t('提交日语打字', 'Submit Japanese typing')}
      </button>
    </form>}
    {dialogue && showEditor?.dialoguePrompts?.length && <ConversationView user={user}
      onStartTask={() => {}} onUpdateUser={() => {}} linkedTask={{ english, language: practiceLanguage, sentence: practice.text, prompts: practice.dialoguePrompts,
        draft: dialogueDraft, onDraftChange: value => {
          setDialogueDraft(value);
          rememberDraft(value.replies.some(Boolean) ? JSON.stringify(value) : '');
        },
        disabled: saving || error === 'login', onSubmit: text => void save(text) }} />}
    {vocabulary && showEditor?.vocabularyPrompt && showEditor.vocabularyCount && <VocabularyView user={user}
      onUpdateUser={() => {}} linkedTask={{ english, language: practiceLanguage, prompt: practice.vocabularyPrompt, count: practice.vocabularyCount,
        draft: vocabularyDraft, onDraftChange: value => {
          setVocabularyDraft(value);
          rememberDraft(value.some(Boolean) ? JSON.stringify(value) : '');
        },
        disabled: saving || error === 'login', onSubmit: text => void save(text) }} />}
    {writing && showEditor && <WritingView user={user} onComplete={() => {}}
      linkedTask={{ english, language: practiceLanguage, sentence: practice.text, draft: textDraft, onDraftChange: updateTextDraft, disabled: saving || error === 'login', onSubmit: text => void save(text) }} />}
    {dictation && showEditor && <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (dictationReady) void save(textDraft);
    }}>
      <button type="button" className="min-h-11 rounded-lg border border-violet-400 px-4" onClick={play}>{t('播放原句', 'Play the passage')}</button>
      {voiceError && <div className="space-y-2">
        <p role="status">{t('设备语音不可用。在线朗读会把原句发送给语音服务。', 'Device speech is unavailable. Online playback sends the passage to the voice service.')}</p>
        <button type="button" className="min-h-11 rounded-lg border border-violet-400 px-4 disabled:opacity-50"
          disabled={onlineStatus === 'loading'} onClick={() => void playOnline()}>
          {onlineStatus === 'loading' ? t('正在合成…', 'Preparing audio…') : t('使用在线朗读', 'Use online playback')}
        </button>
        {onlineStatus === 'error' && <p role="alert">{t('在线朗读暂时不可用，请重试。', 'Online playback is unavailable. Please try again.')}</p>}
      </div>}
      {practiceLanguage !== 'en' && <p id="character-dictation-help" className="text-sm text-muted">
        {korean ? t('用韩文写下听到的内容。标点和空格不计分。', 'Write what you hear in Korean. Punctuation and spaces are ignored.')
          : t('按听到的内容写汉字和假名。标点和空格不计分。', 'Write what you hear in kanji and kana. Punctuation and spaces are ignored.')}
      </p>}
      <label className="block space-y-2">
        <span>{japanese ? t('写下你听到的日语原文', 'Write the Japanese passage you hear') : korean ? t('写下你听到的韩语原文', 'Write the Korean passage you hear') : t('写下你听到的英文原句', 'Write the English passage you hear')}</span>
        <textarea className="block w-full rounded-lg border border-violet-400/40 bg-surface-2 p-3 text-white"
          rows={4} maxLength={2000} value={textDraft} onChange={event => updateTextDraft(event.target.value)}
          lang={practiceLanguage} aria-describedby={practiceLanguage !== 'en' ? 'character-dictation-help' : undefined}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={event => {
            setComposing(false);
            updateTextDraft(event.currentTarget.value);
          }}
          disabled={saving || error === 'login'} />
      </label>
      <button type="submit" disabled={!dictationReady}
        className="min-h-11 rounded-lg bg-violet-600 px-4 disabled:opacity-50">{t('提交听写', 'Submit dictation')}</button>
    </form>}
    {restored && practice && !practice.result && answer !== null && <section className="space-y-3" aria-label={t('恢复的作答', 'Restored answer')}>
      <p className="font-semibold">{t('已恢复上次待提交的作答', 'Your unsent answer was restored')}</p>
      <p className="whitespace-pre-wrap break-words" lang={practiceLanguage}>{answer}</p>
      <button type="button" disabled={saving} onClick={() => {
        try {
          sessionStorage.removeItem(pendingKey);
          sessionStorage.removeItem(draftKey);
        } catch { /* The page can still start over. */ }
        setTextDraft('');
        setVocabularyDraft([]);
        setDialogueDraft({ replies: [], turn: 0 });
        setDraftRestored(false);
        setAnswer(null);
        setRestored(false);
        setError(null);
      }}>{t('放弃这次作答', 'Discard this answer')}</button>
    </section>}
    {saving && <p role="status">{t('正在保存到 Pathmora…', 'Saving to Pathmora…')}</p>}
    {practice?.result && <div role="status" className="space-y-2">
      <p>{dialogue ? t('三轮回答已保存，Pathmora 任务已完成。', 'All three replies were saved. Your Pathmora task is complete.') : vocabulary ? t('词汇结果已保存，Pathmora 任务已完成。', 'Vocabulary results saved. Your Pathmora task is complete.') : writing ? t('短文已保存，Pathmora 任务已完成。', 'Paragraph saved. Your Pathmora task is complete.') : dictation ? t('听写结果已保存，Pathmora 任务已完成。', 'Dictation results saved. Your Pathmora task is complete.') : t('打字结果已保存，Pathmora 任务已完成。', 'Typing results saved. Your Pathmora task is complete.')}</p>
      {(dictation || vocabulary) && practice.text && <p>{t('原句', 'Source passage')} · <span lang={practiceLanguage}>{practice.text}</span></p>}
      {vocabulary && practice.vocabularyAnswers?.length && <div>
        <p className="font-semibold">{t('参考答案', 'Answers in order')}</p>
        <ol lang={practiceLanguage} className="list-decimal space-y-1 pl-6">
          {practice.vocabularyAnswers.map((word, index) => <li key={index}>{word}</li>)}
        </ol>
      </div>}
      {'wordCount' in practice.result
        ? <div><p>{practice.result.wordCount} {t('词', 'words')}</p><p className="mt-2 whitespace-pre-wrap break-words" lang="en">{practice.answer}</p></div>
        : 'characterCount' in practice.result
          ? <div><p>{practice.result.characterCount} {t('字', 'characters')}</p><p className="mt-2 whitespace-pre-wrap break-words" lang={practiceLanguage}>{practice.answer}</p></div>
          : 'turnCount' in practice.result
          ? <ol className="list-decimal space-y-3 pl-6" lang={practiceLanguage}>
              {practice.answer?.split('\n').map((reply, index) => <li key={index}>
                {practiceLanguage !== 'en' && <p className="mb-1 text-sm text-muted">{practice.dialoguePrompts?.[index]}</p>}
                <p className="break-words">{reply}</p>
              </li>)}
            </ol>
          : <p>{dictation ? (practiceLanguage !== 'en' ? t('原文字符匹配率', 'Character match') : t('原句词汇匹配率', 'Source word match')) : t('正确率', 'Accuracy')} {practice.result.accuracy}%（{practice.result.correct}/{practice.result.total}）</p>}
    </div>}
    {(writing || dialogue) && practice?.result && practice.answer && (
      <RewriteFeedbackPanel id={id} account={account} sentence={practice.text} answer={practice.answer}
        trainingMode={dialogue ? 'dialogue' : 'writing'} english={english} practiceLanguage={practiceLanguage} prompts={practice.dialoguePrompts} />
    )}
    {error === 'load' && <p role="alert">{t('暂时无法读取任务。', 'Could not load the task.')} <button type="button" onClick={() => setAttempt(value => value + 1)}>{t('重试', 'Retry')}</button></p>}
    {error === 'save' && answer !== null && <p role="alert">{t('保存未确认，作答已保留。', 'Save could not be confirmed. Your answer is still here.')} <button type="button" onClick={() => void save(answer)}>{t('重试保存', 'Retry saving')}</button></p>}
    {error === 'login' && <p role="alert">{t('账号会话已变化。', 'Your account session changed.')} <a href={login}>{t('重新连接 Pathmora', 'Reconnect to Pathmora')}</a></p>}
    {error === 'missing' && <p role="alert">{t('无法打开这项训练。请返回 Pathmora 核对。', 'Could not open this practice. Check the task in Pathmora.')}</p>}
  </main>;
}
