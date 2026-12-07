import RewriteFeedbackPanel from './RewriteFeedbackPanel';
import ReaderSentenceReview from './ReaderSentenceReview';
import { useEffect, useId, useState } from 'react';
import { readRewriteDraft, writeRewriteDraft } from '../services/rewriteDraft';
import './ReaderSentencePractice.css';

type Assessment = 'can_rewrite' | 'needs_review';
type Practice = { selfAssessment?: Assessment | null; id: string; resourceTitle: string; sentence: string; answer: string | null; submittedAt: string | null };

export default function ReaderSentencePractice({ id, account, english = false }: { id: string; account: number; english?: boolean }) {
  const t = (zh: string, en: string) => english ? en : zh;
  const [practice, setPractice] = useState<Practice | null>(null);
  const [answer, setAnswer] = useState('');
  const [draftRestored, setDraftRestored] = useState(false);
  const [error, setError] = useState('');
  const [assessmentBusy, setAssessmentBusy] = useState(false);
  const [showPrevious, setShowPrevious] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const answerId = useId();
  const draftKey = 'pathmora:rewrite-draft:' + account + ':' + id;
  const endpoint = 'https://pathmora.cn/api/product-account/sentence-practices/' + encodeURIComponent(id);
  const back = 'https://pathmora.cn/?' + new URLSearchParams({ reader_practice: id });
  const connect = 'https://pathmora.cn/?' + new URLSearchParams({ product_return: location.href });

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    fetch(endpoint, { credentials: 'include', cache: 'no-store', headers: { 'X-Pathmora-User': String(account) }, signal: controller.signal }).then(async response => {
      if (controller.signal.aborted) return;
      if (response.status === 404) { setError('missing'); return; }
      if ([401, 403, 409].includes(response.status)) { setError('connect'); return; }
      if (!response.ok) throw Error('Load failed');
      const loaded = await response.json() as Practice;
      if (controller.signal.aborted) return;
      setPractice(loaded);
      if (loaded.submittedAt) {
        writeRewriteDraft(draftKey, null);
      } else {
        const draft = readRewriteDraft(draftKey);
        if (draft) {
          setAnswer(draft.answer);
          setDraftRestored(true);
        }
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError('read');
    });
    return () => controller.abort();
  }, [account, draftKey, endpoint, refresh]);

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (busy || !answer.trim() || error === 'connect') return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Pathmora-User': String(account) },
        body: JSON.stringify({ answer: answer.trim() }),
        signal: AbortSignal.timeout(12000),
      });
      if ([401, 403].includes(response.status)) { setError('connect'); return; }
      if (response.status === 409) {
        const body = await response.json().catch(() => null);
        if (body?.code === 'PRACTICE_ALREADY_SUBMITTED') {
          setRefresh(value => value + 1);
          return;
        }
        setError('connect');
        return;
      }
      if (response.status === 404) { setPractice(null); setError('missing'); return; }
      if (!response.ok) throw Error('Save failed');
      setPractice(await response.json());
      writeRewriteDraft(draftKey, null);
    } catch {
      setError('save');
    } finally {
      setBusy(false);
    }
  }

  async function assess(assessment: Assessment) {
    if (!practice?.submittedAt || assessmentBusy || error === 'connect') return;
    setAssessmentBusy(true);
    setError('');
    try {
      const response = await fetch(endpoint + '/self-assessment', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Pathmora-User': String(account) },
        body: JSON.stringify({ assessment, previous: practice.selfAssessment ?? null }),
        signal: AbortSignal.timeout(12000),
      });
      if ([401, 403].includes(response.status)) { setError('connect'); return; }
      if (response.status === 409) {
        const body = await response.json().catch(() => null);
        if (body?.code === 'PRACTICE_NOT_SUBMITTED' || body?.code === 'ASSESSMENT_CHANGED') setRefresh(value => value + 1);
        else setError('connect');
        return;
      }
      if (response.status === 404) { setPractice(null); setError('missing'); return; }
      if (!response.ok) throw Error('Assessment failed');
      setPractice(await response.json());
    } catch {
      setError('assessment');
    } finally {
      setAssessmentBusy(false);
    }
  }

  const reviewTask = new URLSearchParams(location.search).get('review_task') || '';
  if (practice?.submittedAt && error !== 'connect' && reviewTask.startsWith('reader-review-' + id + '-')) {
    return <ReaderSentenceReview account={account} id={id} taskId={reviewTask}
      sentence={practice.sentence} previousAnswer={practice.answer} title={practice.resourceTitle} english={english} />;
  }

  return <main className="reader-sentence-page">
    <section className="reader-sentence-card" aria-labelledby="reader-sentence-title">
      <a href="/">LinguaFlow</a>
      <h1 id="reader-sentence-title">{t('用自己的话改写', 'Rewrite in your own words')}</h1>
      {!practice && !error && <p role="status">{t('正在加载原句…', 'Loading the source sentence…')}</p>}
      {practice && error !== 'connect' && <>
        <p className="reader-sentence-source">{practice.resourceTitle}</p>
        <blockquote lang="en">{practice.sentence}</blockquote>
        {practice.submittedAt
          ? <>
            <p role="status">{t('已提交到 Pathmora', 'Submitted to Pathmora')}</p>
            {practice.selfAssessment === 'needs_review' && !showPrevious
              ? <>
                <p>{t('先用一句英文复述原意，再检查上次的写法。', 'Restate the meaning in one English sentence, then compare it with your previous answer.')}</p>
                <button type="button" onClick={() => setShowPrevious(true)}>{t('查看上次改写', 'View previous rewrite')}</button>
              </>
              : <p lang="en" className="reader-sentence-result">{practice.answer}</p>}
            <fieldset className="reader-sentence-assessment" disabled={assessmentBusy || error === 'connect'}>
              <legend>{t('这句话下次需要复习吗？', 'Do you need to practise this sentence again?')}</legend>
              <button type="button" aria-pressed={practice.selfAssessment === 'can_rewrite'}
                onClick={() => void assess('can_rewrite')}>{t('我能独立改写', 'I can rewrite it on my own')}</button>
              <button type="button" aria-pressed={practice.selfAssessment === 'needs_review'}
                onClick={() => void assess('needs_review')}>{t('我还需要练', 'I need more practice')}</button>
            </fieldset>
            {practice.answer && <RewriteFeedbackPanel id={id} account={account} sentence={practice.sentence} answer={practice.answer} english={english} />}
            {practice.selfAssessment && <p role="status">
              {practice.selfAssessment === 'needs_review' ? t('已标记复习，下次生成这本书的计划时会优先安排。', 'Marked for review. Your next plan for this book will prioritize it.') : t('已更新自评，后续计划会继续阅读。', 'Self-assessment updated. Your next plan will continue with reading.')}
            </p>}
          </>
          : <form onSubmit={submit}>
              <label htmlFor={answerId}>{t('用一句英文保留原意，至少换一种说法。', 'Express the same meaning in one English sentence using different words.')}</label>
              {draftRestored && <p role="status">{t('已恢复此标签页的改写草稿。', 'Your rewrite draft in this tab was restored.')}</p>}
              <textarea id={answerId} lang="en" maxLength={1000} rows={4} value={answer} disabled={busy}
                onChange={event => {
                  const value = event.target.value;
                  setAnswer(value);
                  setDraftRestored(false);
                  writeRewriteDraft(draftKey, { answer: value });
                }} />
              <button type="submit" disabled={busy || !answer.trim() || error === 'connect'}>
                {busy ? t('正在提交…', 'Submitting…') : t('提交到 Pathmora', 'Submit to Pathmora')}
              </button>
            </form>}
      </>}
      {error === 'missing' && <p role="alert">{t('当前账号找不到这项练习。请从 Pathmora 重新打开。', 'This practice is unavailable for your account. Open it again from Pathmora.')}</p>}
      {error === 'read' && <p role="alert">{t('暂时无法加载。', 'Could not load this practice.')} <button type="button" onClick={() => setRefresh(value => value + 1)}>{t('重试', 'Retry')}</button></p>}
      {error === 'connect' && <p role="alert">{t('账号会话已变化。', 'Your account session changed.')} <a href={connect}>{t('重新连接 Pathmora', 'Reconnect to Pathmora')}</a></p>}
      {error === 'assessment' && <p role="alert">{t('自评未确认，请再点一次重试。', 'Your self-assessment could not be saved. Try again.')}</p>}
      {error === 'save' && <p role="alert">{t('提交未确认，输入已保留，请重试。', 'Submission could not be confirmed. Your answer is still here. Try again.')}</p>}
      <a href={back}>{t('返回 Pathmora 查看练习', 'Back to your Pathmora practice')}</a>
    </section>
  </main>;
}
