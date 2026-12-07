
import { uuid } from '../utils/uuid';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { UserProfile, VocabularyItem } from '../types';
import { getVocabulary, saveVocabularyItem, deleteVocabularyItem, addActivity, getDueVocabulary, updateVocabularyItem, reviewVocabulary, importStarterVocab } from '../services/storageService';
import { generateWordDetails, playWord } from '../services/aiService';
import { lookupWord } from '../services/dictionary';
import { repairVocabulary, countIncompleteVocab, clearVocabRepairMisses } from '../services/vocabRepair';
import { getStarterVocab, getStarterVocabLabel } from '../data/starterVocab';
import { BookA, Plus, Search, Trash2, Sparkles, Volume2, Tag, Loader2, Save, X, Repeat, Check, XCircle, Layers, Download } from 'lucide-react';

interface VocabularyViewProps {
  user: UserProfile;
  onUpdateUser: (user: UserProfile) => void;
  initialView?: 'browse' | 'review';
  linkedTask?: { english?: boolean; language?: 'ja' | 'ko' | 'en'; prompt: string; count: number; draft: string[]; onDraftChange: (draft: string[]) => void; disabled: boolean; onSubmit: (answer: string) => void };
}

const VocabularyView: React.FC<VocabularyViewProps> = ({ user, onUpdateUser, initialView = 'browse', linkedTask }) => {
  const [items, setItems] = useState<VocabularyItem[]>([]);
  const [linkedComposing, setLinkedComposing] = useState(false);
  const [filter, setFilter] = useState('');
  const [viewMode, setViewMode] = useState<'browse' | 'review'>(initialView);
  const [dueCount, setDueCount] = useState(0);
  // 历史词条补释义（纯词典，零 AI）：后台补全 + 可见状态 + 手动重试
  const [repairMsg, setRepairMsg] = useState('');
  const [repairing, setRepairing] = useState(false);
  const repairBusy = useRef(false);
  const incompleteCount = countIncompleteVocab(items);

  // Review state
  const [queue, setQueue] = useState<VocabularyItem[]>([]);
  const [reviewIdx, setReviewIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [reviewDone, setReviewDone] = useState(0);

  // Modal State
  const [isAdding, setIsAdding] = useState(false);
  const [newWord, setNewWord] = useState('');
  const [definition, setDefinition] = useState('');
  const [example, setExample] = useState('');
  const [partOfSpeech, setPartOfSpeech] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  // 英文单词发音口音（有道 dictvoice：uk=英式 type=2 / us=美式 type=1）；雅思默认英式
  const [accent, setAccent] = useState<'uk' | 'us'>('uk');
  // 新人起步词：词库为空时一键导入内置 A1 词（不自动写入用户数据）
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const starterWords = getStarterVocab(user.learningLanguage);

  useEffect(() => { setImportMsg(null); }, [user.learningLanguage]);

  const handleImportStarter = () => {
    const n = importStarterVocab(user.learningLanguage, starterWords);
    setItems(getVocabulary().filter(v => v.language === user.learningLanguage));
    setDueCount(getDueVocabulary().filter(v => v.language === user.learningLanguage).length);
    setImportMsg(n > 0 ? `已导入 ${n} 个起步词，可以开始复习了` : '这些词已经在词库里了');
  };

  // 两处空状态共用的导入入口
  const starterImportButton = (
    <div className="flex flex-col items-center gap-2">
      {starterWords.length > 0 && (
        <>
          <button
            onClick={handleImportStarter}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-neon text-white font-bold hover:bg-neon/80 shadow-glow-neon"
          >
            <Download size={16} /> 导入 {starterWords.length} 个 A1 起步词
          </button>
          <span className="text-[11px] text-faint">
            {getStarterVocabLabel(user.learningLanguage)} · 静态内容，无需 AI
          </span>
        </>
      )}
      <button
        onClick={() => { setViewMode('browse'); setIsAdding(true); }}
        className="text-xs text-muted hover:text-white transition-colors"
      >
        {starterWords.length > 0 ? '或手动添加单词' : '去添加单词'}
      </button>
      {importMsg && <p className="text-xs text-emerald-300 mt-1">{importMsg}</p>}
    </div>
  );

  /**
   * 老词条没有 definition / partOfSpeech（词典上线前存的），卡片会显示空白 + 「词性」占位。
   * 进词库时静默批量补一次，只查本地 / 服务器词典，不调 AI、不弹授权、不花额度。
   * 幂等：修好后下次进来没有待补项，零写入；单次最多 40 条、4 并发。
   */
  const runRepair = useCallback(async (list: VocabularyItem[], lang: string, force = false) => {
    if (repairBusy.current) return;
    repairBusy.current = true;
    setRepairing(true);
    if (force) clearVocabRepairMisses();
    try {
      const r = await repairVocabulary(list, lang, {
        force,
        onProgress: (done, total) => setRepairMsg(`正在从词典补全历史词条 ${done}/${total}…`),
      });
      if (r.fixed) {
        setItems(r.items);
        setDueCount(getDueVocabulary().filter(v => v.language === lang).length);
        setRepairMsg(`已从词典补全 ${r.fixed} 个历史单词的释义${r.missing ? `，还有 ${r.missing} 个词典里没查到` : ''}`);
      } else if (r.missing) {
        setRepairMsg(`这 ${r.missing} 个词没查到：可先在「我的资料 → 本地词典」下载词库，再点「补全释义」重试，或点开手动补`);
      } else {
        setRepairMsg('');
      }
    } catch {
      setRepairMsg('');
    } finally {
      repairBusy.current = false;
      setRepairing(false);
    }
  }, []);

  useEffect(() => {
    if (linkedTask) return;
    // Filter items by current learning language
    const list = getVocabulary().filter(v => v.language === user.learningLanguage);
    setItems(list);
    setDueCount(getDueVocabulary().filter(v => v.language === user.learningLanguage).length);
    void runRepair(list, user.learningLanguage);
  }, [user.learningLanguage, user, runRepair, linkedTask]);

  const startReview = () => {
    const due = getDueVocabulary().filter(v => v.language === user.learningLanguage);
    setQueue(due);
    setReviewIdx(0);
    setReviewDone(0);
    setRevealed(false);
    setViewMode('review');
  };

  const handleReview = (known: boolean) => {
    const current = queue[reviewIdx];
    if (!current) return;
    const updated = reviewVocabulary(current, known);
    updateVocabularyItem(updated);
    // 复习计入活动：给 XP + 记日志 + 推进「复习」任务（details.review 标记，避免添加单词也算复习）
    const { user: updatedUser } = addActivity(
      user,
      'vocabulary',
      user.learningLanguage,
      known ? 3 : 1,
      `复习单词：${current.word}（${known ? '记住' : '需重练'}）`,
      { word: current.word, review: true }
    );
    onUpdateUser(updatedUser);
    setReviewDone((d) => d + 1);
    setRevealed(false);
    if (reviewIdx + 1 < queue.length) {
      setReviewIdx((i) => i + 1);
    } else {
      setQueue([]);
    }
  };

  const handleAIAutoFill = async () => {
    if (!newWord.trim()) return;
    setIsGenerating(true);
    try {
      // 先查本地 / 服务器词典（不花 AI 额度、无需授权）；查不到才退回 AI 补例句。
      // lookupWord 内部已按「目标语言 → 文字系统 → 英语」回退，学日语的人记英文单词也能命中。
      const hit = await lookupWord(newWord, user.learningLanguage);
      if (hit) {
        setDefinition(hit.meaning);
        setPartOfSpeech(hit.pos || '');
        return;
      }
      const details = await generateWordDetails(newWord, user.learningLanguage, user.nativeLanguage);
      setDefinition(details.definition);
      setExample(details.example);
      setPartOfSpeech(details.partOfSpeech);
    } catch (error) {
      console.error(error);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleSave = () => {
    if (!newWord.trim()) return;

    const newItem: VocabularyItem = {
      id: uuid(),
      word: newWord,
      definition,
      exampleSentence: example,
      partOfSpeech,
      language: user.learningLanguage,
      createdAt: Date.now()
    };

    saveVocabularyItem(newItem);
    setItems(prev => [newItem, ...prev]);
    
    // Award a little XP for building vocab
    const { user: updatedUser } = addActivity(
        user,
        'vocabulary',
        user.learningLanguage,
        5, // 5 XP per word
        `已添加单词：${newWord}`,
        { word: newWord }
    );
    onUpdateUser(updatedUser);

    resetForm();
  };

  const handleDelete = (id: string) => {
    deleteVocabularyItem(id);
    setItems(prev => prev.filter(i => i.id !== id));
  };

  const resetForm = () => {
    setNewWord('');
    setDefinition('');
    setExample('');
    setPartOfSpeech('');
    setIsAdding(false);
  };

  const filteredItems = items.filter(i =>
    i.word.toLowerCase().includes(filter.toLowerCase()) ||
    (i.definition || '').toLowerCase().includes(filter.toLowerCase())
  );

  if (linkedTask) {
    const indexes = Array.from({ length: linkedTask.count }, (_, index) => index);
    const linkedAnswers = linkedTask.draft;
    const updateBlank = (index: number, value: string) => {
      linkedTask.onDraftChange(indexes.map(blank => blank === index ? value : linkedAnswers[blank] ?? ''));
    };
    const isReady = !linkedComposing && indexes.length > 0 && indexes.every(index => linkedAnswers[index]?.trim());
    return <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (isReady && !linkedTask.disabled) linkedTask.onSubmit(indexes.map(index => linkedAnswers[index]).join('\n'));
    }}>
      <blockquote lang={linkedTask.language ?? 'en'} className="break-words rounded-lg border border-line p-4 text-gray-200">{linkedTask.prompt}</blockquote>
      {linkedTask.language === 'ko' && <p className="text-sm text-muted">
        {linkedTask.english ? 'Fill each blank with the exact form used in the passage.' : '每个空请填入原文中的词形。'}
      </p>}
      {indexes.map(index => <label key={index} className="block space-y-2">
        <span>{linkedTask.english ? `Fill blank ${index + 1}` : `补全第 ${index + 1} 空`}</span>
        <input className="block w-full rounded-lg border border-line bg-surface-2 p-3 text-white" autoComplete="off"
          value={linkedAnswers[index] ?? ''} maxLength={160} lang={linkedTask.language ?? 'en'} disabled={linkedTask.disabled}
          onCompositionStart={() => setLinkedComposing(true)} onCompositionEnd={event => {
            const value = event.currentTarget.value;
            updateBlank(index, value);
            setLinkedComposing(false);
          }}
          onChange={event => updateBlank(index, event.target.value)} />
      </label>)}
      <button type="submit" disabled={!isReady || linkedTask.disabled} className="min-h-11 rounded-lg bg-violet-600 px-4 disabled:opacity-50">{linkedTask.english ? 'Submit vocabulary practice' : '提交词汇练习'}</button>
    </form>;
  }

  return (
    <div className="max-w-5xl mx-auto h-[calc(100vh-140px)] flex flex-col">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-center gap-4 mb-6">
        <div>
           <h2 className="text-2xl font-bold text-white flex items-center gap-2">
             <BookA className="text-neon-2" /> 词汇库
           </h2>
           <p className="text-muted text-sm">为 {user.learningLanguage} 建立你的私人词典。</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex bg-white/5 rounded-xl p-1 border border-white/10">
            <button
              onClick={() => setViewMode('browse')}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition-colors ${viewMode === 'browse' ? 'bg-neon text-white shadow-glow-neon' : 'text-muted hover:text-white'}`}
            >
              <Layers size={16} className="inline mr-1 -mt-0.5" /> 词库
            </button>
            <button
              onClick={startReview}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition-colors ${viewMode === 'review' ? 'bg-neon text-white shadow-glow-neon' : 'text-muted hover:text-white'}`}
            >
              <Repeat size={16} className="inline mr-1 -mt-0.5" /> 复习{dueCount > 0 ? ` (${dueCount})` : ''}
            </button>
          </div>
          <button
             onClick={() => setIsAdding(true)}
             className="px-6 py-3 bg-neon hover:bg-neon/80 text-white rounded-xl font-bold shadow-glow-neon flex items-center gap-2 transition-all"
          >
              <Plus size={20} /> 添加单词
          </button>
        </div>
      </div>

      {/* Review Mode (SRS) */}
      {viewMode === 'review' && (
        <div className="max-w-2xl mx-auto w-full">
          {queue.length > 0 ? (
            <div className="glass-panel rounded-2xl p-4 md:p-8 text-center">
              <div className="flex justify-between items-center mb-4 text-xs text-muted">
                <span>复习进度 {reviewDone}/{queue.length}</span>
                <span className="px-2 py-0.5 rounded-full bg-surface-2 border border-line-strong">
                  Box {queue[reviewIdx]?.box ?? 1}
                </span>
              </div>
              <div className="flex items-center justify-center gap-2.5 text-3xl font-bold text-white mb-2">
                <span>{queue[reviewIdx]?.word}</span>
                <button
                  onClick={() => playWord(queue[reviewIdx]?.word || '', user.learningLanguage, accent)}
                  className="text-muted hover:text-neon-2 active:scale-90 transition-all shrink-0"
                  title="朗读单词"
                  aria-label="朗读单词"
                >
                  <Volume2 size={22} />
                </button>
              </div>
              <span className={`text-xs font-mono text-neon-2 px-2 py-0.5 bg-neon-2/10 rounded-full border border-neon-2/20 inline-block ${user.learningLanguage === 'English' ? 'mb-3' : 'mb-6'}`}>
                {queue[reviewIdx]?.partOfSpeech || '词性'}
              </span>
              {user.learningLanguage === 'English' && (
                <div className="flex items-center justify-center mb-6">
                  <div className="flex bg-white/5 rounded-lg p-0.5 border border-white/10 text-xs">
                    <button
                      onClick={() => setAccent('uk')}
                      className={`px-2.5 py-1 rounded ${accent === 'uk' ? 'bg-neon text-white' : 'text-muted hover:text-white'}`}
                      title="英式发音（有道）"
                    >英 UK</button>
                    <button
                      onClick={() => setAccent('us')}
                      className={`px-2.5 py-1 rounded ${accent === 'us' ? 'bg-neon text-white' : 'text-muted hover:text-white'}`}
                      title="美式发音（有道）"
                    >美 US</button>
                  </div>
                </div>
              )}

              {!revealed ? (
                <div className="space-y-4">
                  <button
                    onClick={() => setRevealed(true)}
                    className="w-full py-3 rounded-xl bg-neon text-white font-bold hover:bg-neon/80 shadow-glow-neon"
                  >
                    显示答案
                  </button>
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="p-4 bg-white/5 rounded-xl text-left">
                    <p className="text-gray-200 text-sm mb-2">{queue[reviewIdx]?.definition}</p>
                    {queue[reviewIdx]?.exampleSentence && (
                      <p className="text-muted text-xs italic">"{queue[reviewIdx]?.exampleSentence}"</p>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      onClick={() => handleReview(false)}
                      className="py-3 rounded-xl bg-red-600/20 text-red-300 border border-red-700/40 font-bold hover:bg-red-600/30 flex items-center justify-center gap-2"
                    >
                      <XCircle size={18} /> 还没记住
                    </button>
                    <button
                      onClick={() => handleReview(true)}
                      className="py-3 rounded-xl bg-green-600/20 text-green-300 border border-green-700/40 font-bold hover:bg-green-600/30 flex items-center justify-center gap-2"
                    >
                      <Check size={18} /> 记住了
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : reviewDone === 0 && items.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center">
              <BookA size={40} className="text-neon-2 mx-auto mb-4" />
              <div className="text-xl font-bold text-white mb-1">词库还是空的</div>
              <p className="text-muted text-sm mb-6">先导入一批 {getStarterVocabLabel(user.learningLanguage)}，就能立刻开始间隔复习和拼写练习。</p>
              {starterImportButton}
            </div>
          ) : reviewDone === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center">
              <Repeat size={40} className="text-neon-2 mx-auto mb-4" />
              <div className="text-xl font-bold text-white mb-1">今天没有到期需要复习的单词</div>
              <p className="text-muted text-sm mb-6">词库共 {items.length} 个词。可以先去添加新词，或稍后再来复习。</p>
              <button
                onClick={() => setViewMode('browse')}
                className="px-6 py-3 rounded-xl bg-neon text-white font-bold hover:bg-neon/80 shadow-glow-neon"
              >
                返回词库
              </button>
            </div>
          ) : (
            <div className="glass-panel rounded-2xl p-10 text-center">
              <Repeat size={40} className="text-green-400 mx-auto mb-4" />
              <div className="text-xl font-bold text-white mb-1">本轮复习完成 🎉</div>
              <p className="text-muted text-sm mb-6">你刚刚复习了 {reviewDone} 个单词。间隔复习让记忆更牢。</p>
              <button
                onClick={() => setViewMode('browse')}
                className="px-6 py-3 rounded-xl bg-neon text-white font-bold hover:bg-neon/80 shadow-glow-neon"
              >
                返回词库
              </button>
            </div>
          )}
        </div>
      )}

      {/* Search & List (browse) */}
      {viewMode === 'browse' && (
      <div className="flex-1 glass-panel rounded-xl overflow-hidden flex flex-col">
          <div className="p-4 border-b border-line-strong bg-white/5">
              <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" size={18} />
                  <input
                    type="text"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="搜索你的单词…"
                    className="w-full bg-dark/60 border border-line-strong rounded-lg pl-10 pr-4 py-3 text-white focus:ring-2 focus:ring-neon focus:border-transparent outline-none"
                  />
              </div>
              {(repairMsg || incompleteCount > 0) && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className={repairing ? 'text-neon-2' : 'text-emerald-300'}>
                    {repairing && <Loader2 size={11} className="inline animate-spin mr-1" />}
                    {repairMsg || `还有 ${incompleteCount} 个词没写释义`}
                  </span>
                  {incompleteCount > 0 && (
                    <button
                      onClick={() => { void runRepair(items, user.learningLanguage, true); }}
                      disabled={repairing}
                      className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 font-bold text-gray-200 transition hover:bg-white/10 disabled:opacity-50"
                      title="只查本地 / 服务器词典，不调用 AI"
                    >
                      <Sparkles size={11} className="inline mr-1 -mt-0.5" /> 补全释义 ({incompleteCount})
                    </button>
                  )}
                </div>
              )}
          </div>

          <div className="flex-1 overflow-y-auto custom-scrollbar p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 content-start">
              {items.length === 0 ? (
                  <div className="col-span-full flex flex-col items-center justify-center h-64 text-muted gap-3">
                      <BookA size={48} className="mb-1 opacity-30" />
                      <p>还没有保存单词。</p>
                      {starterImportButton}
                  </div>
              ) : filteredItems.length === 0 ? (
                  <div className="col-span-full text-center text-muted py-12">没有找到匹配项。</div>
              ) : (
                  filteredItems.map(item => (
                      <div key={item.id} className="bg-dark/40 border border-line-strong rounded-xl p-4 hover:border-neon/40 transition-all group relative hover:shadow-glow-sm">
                          <div className="flex justify-between items-start mb-2">
                              <div>
                                  <div className="flex items-center gap-2">
                                      <h3 className="text-xl font-bold text-white">{item.word}</h3>
                                      <button
                                        onClick={() => playWord(item.word, user.learningLanguage, accent)}
                                        className="text-muted hover:text-neon-2 transition-colors"
                                        title="朗读单词"
                                      >
                                        <Volume2 size={16} />
                                      </button>
                                  </div>
                                  <span className="text-xs font-mono text-neon-2 px-2 py-0.5 bg-neon-2/10 rounded-full border border-neon-2/20 inline-block mt-1">
                                      {item.partOfSpeech || '词性'}
                                  </span>
                              </div>
                              <button 
                                onClick={() => handleDelete(item.id)}
                                className="text-faint hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity p-1"
                              >
                                  <Trash2 size={16} />
                              </button>
                          </div>
                          
                          <p className="text-gray-300 text-sm mb-3 font-medium">{item.definition}</p>
                          
                          {item.exampleSentence && (
                              <div className="bg-white/5 p-2 rounded-lg text-xs text-muted italic border-l-2 border-neon/40">
                                  "{item.exampleSentence}"
                              </div>
                          )}
                          
                          <div className="mt-3 text-[10px] text-faint flex justify-end">
                              添加于 {new Date(item.createdAt).toLocaleDateString()}
                          </div>
                      </div>
                  ))
              )}
          </div>
      </div>
      )}

      {/* Add Word Modal */}
      {isAdding && (
          <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200">
              <div className="glass-panel rounded-2xl w-full max-w-md shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
                  <div className="p-4 border-b border-line-strong flex justify-between items-center bg-white/5">
                      <h3 className="font-bold text-white">添加新单词</h3>
                      <button onClick={resetForm} className="text-muted hover:text-white"><X size={20} /></button>
                  </div>
                  
                  <div className="p-4 md:p-6 space-y-4 overflow-y-auto">
                      <div>
                          <label className="block text-xs font-bold text-muted uppercase mb-1">单词</label>
                          <div className="flex gap-2">
                              <input 
                                  type="text" 
                                  value={newWord}
                                  onChange={(e) => setNewWord(e.target.value)}
                                  className="flex-1 bg-dark border border-line-strong rounded-lg px-4 py-2 text-white outline-none focus:border-neon"
                                  placeholder="输入单词（如 Serendipity）"
                                  autoFocus
                              />
                              <button 
                                  onClick={handleAIAutoFill}
                                  disabled={!newWord || isGenerating}
                                  className="bg-neon/20 hover:bg-neon/30 text-neon border border-neon/50 px-3 py-2 rounded-lg transition-colors"
                                  title="自动填充释义（本地词典优先，查不到才用 AI）"
                              >
                                  {isGenerating ? <Loader2 size={20} className="animate-spin" /> : <Sparkles size={20} />}
                              </button>
                          </div>
                      </div>

                      <div>
                          <label className="block text-xs font-bold text-muted uppercase mb-1">词性</label>
                          <input 
                              type="text" 
                              value={partOfSpeech}
                              onChange={(e) => setPartOfSpeech(e.target.value)}
                              className="w-full bg-dark border border-line-strong rounded-lg px-4 py-2 text-white outline-none focus:border-neon"
                              placeholder="例如：名词、动词"
                          />
                      </div>

                      <div>
                          <label className="block text-xs font-bold text-muted uppercase mb-1">释义（{user.nativeLanguage}）</label>
                          <textarea 
                              value={definition}
                              onChange={(e) => setDefinition(e.target.value)}
                              className="w-full bg-dark border border-line-strong rounded-lg px-4 py-2 text-white outline-none focus:border-neon resize-none h-20"
                              placeholder="含义…"
                          />
                      </div>

                      <div>
                          <label className="block text-xs font-bold text-muted uppercase mb-1">例句（{user.learningLanguage}）</label>
                          <textarea 
                              value={example}
                              onChange={(e) => setExample(e.target.value)}
                              className="w-full bg-dark border border-line-strong rounded-lg px-4 py-2 text-white outline-none focus:border-neon resize-none h-20"
                              placeholder="用法示例…"
                          />
                      </div>
                  </div>

                  <div className="p-4 border-t border-line-strong bg-white/5 flex justify-end gap-3">
                      <button onClick={resetForm} className="px-4 py-2 text-muted hover:text-white font-medium">取消</button>
                      <button 
                          onClick={handleSave}
                          disabled={!newWord}
                          className="px-6 py-2 bg-green-600 hover:bg-green-500 hover:brightness-110 text-white rounded-lg font-bold shadow-lg flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                          <Save size={18} /> 保存单词
                      </button>
                  </div>
              </div>
          </div>
      )}
    </div>
  );
};

export default VocabularyView;
