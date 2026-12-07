import RewriteFeedbackPanel from './RewriteFeedbackPanel';
import { useEffect, useId, useState } from 'react';

import { readRewriteDraft, writeRewriteDraft, type RewriteAssessment } from '../services/rewriteDraft';
type ReviewResult = { taskId: string; answer: string; assessment: RewriteAssessment; submittedAt: string };

export default function ReaderSentenceReview({ account, id, taskId, sentence, previousAnswer, title, english }: {
  account: number;
  id: string;
  taskId: string;
  sentence: string;
  previousAnswer: string | null;
  title: string;
  english: boolean;
}) {
  const t = (zh: string, en: string) => english ? en : zh;
  const [result, setResult] = useState<ReviewResult | null>(null);
  const [answer, setAnswer] = useState('');
  const [draftRestored, setDraftRestored] = useState(false);
  const [assessment, setAssessment] = useState<RewriteAssessment>('undecided');
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'connect' | 'missing' | 'read-error' | 'save-error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const inputId = useId();
  const draftKey = 'pathmora:rewrite-draft:' + account + ':' + taskId;
  const endpoint = 'https://pathmora.cn/api/product-account/sentence-practices/' + encodeURIComponent(id) + '/review-result';
  const back = 'https://pathmora.cn/?' + new URLSearchParams({ reader_practice: id, review_result: taskId });
  const connect = 'https://pathmora.cn/?' + new URLSearchParams({ product_return: location.href });

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    fetch(endpoint + '?' + new URLSearchParams({ taskId }), {
      credentials: 'include', cache: 'no-store', headers: { 'X-Pathmora-User': String(account) }, signal: controller.signal,
    }).then(async response => {
      if (controller.signal.aborted) return;
      if ([401, 403, 409].includes(response.status)) { setStatus('connect'); return; }
      if (response.status === 404) { setStatus('missing'); return; }
      if (!response.ok) throw Error('Could not load review result');
      const data = await response.json();
      if (controller.signal.aborted) return;
      setResult(data.result);
      if (data.result) {
        writeRewriteDraft(draftKey, null);
      } else {
        const draft = readRewriteDraft(draftKey);
        if (draft) {
          setAnswer(draft.answer);
          setAssessment(draft.assessment ?? 'undecided');
          setDraftRestored(true);
        }
      }
      setStatus('ready');
    }).catch(() => { if (!controller.signal.aborted) setStatus('read-error'); });
    return () => controller.abort();
  }, [account, draftKey, endpoint, taskId, attempt]);

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!answer.trim() || (status !== 'ready' && status !== 'save-error')) return;
    setStatus('saving');
    try {
      const response = await fetch(endpoint, {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Pathmora-User': String(account) },
        body: JSON.stringify({ taskId, answer: answer.trim(), assessment }),
        signal: AbortSignal.timeout(12000),
      });
      if ([401, 403].includes(response.status)) { setStatus('connect'); return; }
      if (response.status === 404) { setStatus('missing'); return; }
      if (response.status === 409) {
        const body = await response.json().catch(() => null);
        if (body?.code === 'REVIEW_ALREADY_SUBMITTED') setAttempt(value => value + 1);
        else setStatus('connect');
        return;
      }
      if (!response.ok) throw Error('Could not save review');
      setResult((await response.json()).result);
      writeRewriteDraft(draftKey, null);
      setStatus('ready');
    } catch {
      setStatus('save-error');
    }
  }

  function updateDraft(nextAnswer: string, nextAssessment: RewriteAssessment) {
    setAnswer(nextAnswer);
    setAssessment(nextAssessment);
    setDraftRestored(false);
    writeRewriteDraft(draftKey, { answer: nextAnswer, assessment: nextAssessment });
  }

  return <main className="reader-sentence-page">
    <section className="reader-sentence-card" aria-labelledby="reader-review-title">
      <h1 id="reader-review-title">{t('再改写一次', 'Rewrite this sentence again')}</h1>
      <p className="reader-sentence-source">{title}</p>
      <blockquote lang="en">{sentence}</blockquote>
      {status === 'loading' && <p role="status">{t('正在读取复习任务…', 'Loading your review…')}</p>}
      {status === 'connect' && <p role="alert">{t('账号会话已变化。', 'Your account session changed.')} <a href={connect}>{t('重新连接 Pathmora', 'Reconnect to Pathmora')}</a></p>}
      {status === 'missing' && <p role="alert">{t('这项复习任务不可用，请从 Pathmora 今日计划重新打开。', 'This review is unavailable. Open it again from your Pathmora plan.')}</p>}
      {status === 'read-error' && <p role="alert">{t('暂时无法读取任务。', 'Could not load this review.')} <button type="button" onClick={() => setAttempt(value => value + 1)}>{t('重试', 'Retry')}</button></p>}
      {status === 'save-error' && <p role="alert">{t('复习结果未确认，输入已保留，请重试。', 'Saving could not be confirmed. Your answer is still here. Try again.')}</p>}
      {result ? <>
        <p role="status">{t('复习结果已保存，Pathmora 任务已完成。', 'Review saved. Your Pathmora task is complete.')}</p>
        <p>{t('本次改写', 'This rewrite')}</p>
        <p lang="en" className="reader-sentence-result">{result.answer}</p>
        <RewriteFeedbackPanel id={id} account={account} sentence={sentence} answer={result.answer} taskId={taskId} english={english} />
        {previousAnswer && <><p>{t('首次改写', 'First rewrite')}</p><p lang="en" className="reader-sentence-result">{previousAnswer}</p></>}
      </> : ['ready', 'saving', 'save-error'].includes(status) && <form onSubmit={submit}>
        <label htmlFor={inputId}>{t('用一句英文重新表达原意。', 'Restate the meaning in one English sentence.')}</label>
        {draftRestored && <p role="status">{t('已恢复此标签页的复习草稿。', 'Your review draft in this tab was restored.')}</p>}
        <textarea id={inputId} rows={4} maxLength={1000} value={answer} disabled={status === 'saving'} lang="en"
          onChange={event => updateDraft(event.target.value, assessment)} />
        <fieldset className="reader-sentence-assessment" disabled={status === 'saving'}>
          <legend>{t('下次还需要练这句吗？', 'Do you need to practise this sentence again?')}</legend>
          <label><input type="radio" checked={assessment === 'undecided'} onChange={() => updateDraft(answer, 'undecided')} /> {t('暂不自评', 'Skip self-assessment')}</label>
          <label><input type="radio" checked={assessment === 'needs_review'} onChange={() => updateDraft(answer, 'needs_review')} /> {t('还需要练', 'I need more practice')}</label>
          <label><input type="radio" checked={assessment === 'can_rewrite'} onChange={() => updateDraft(answer, 'can_rewrite')} /> {t('能独立改写', 'I can rewrite it on my own')}</label>
        </fieldset>
        <button type="submit" disabled={!answer.trim() || status === 'saving'}>{status === 'saving' ? t('正在保存…', 'Saving…') : t('保存复习结果', 'Save review')}</button>
      </form>}
      <a href={back}>{t('返回 Pathmora 查看练习', 'Back to your Pathmora practice')}</a>
    </section>
  </main>;
}
