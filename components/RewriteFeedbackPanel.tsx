import { useEffect, useRef, useState } from 'react';
import AiConsentDialog from './AiConsentDialog';
import { checkLinkedTraining, checkReaderRewrite, hasUsableProvider, parseRewriteFeedback, type RewriteFeedback } from '../services/aiService';
import { isAiDisabledError } from '../services/aiConsent';

export default function RewriteFeedbackPanel({ id, account, sentence, answer, taskId, trainingMode, prompts, english = false, practiceLanguage = 'en' }: {
  id: string; account: number; sentence: string; answer: string; taskId?: string; trainingMode?: 'writing' | 'dialogue'; prompts?: string[]; english?: boolean; practiceLanguage?: 'en' | 'ja' | 'ko';
}) {
  const t = (zh: string, en: string) => english ? en : zh;
  const path = trainingMode ? 'linguaflow-' + trainingMode : 'sentence-practices';
  const endpoint = 'https://pathmora.cn/api/product-account/' + path + '/' + encodeURIComponent(id) + '/feedback';
  const draftKey = 'pathmora:feedback-pending:' + account + ':' + id
    + (trainingMode ? '' : ':rewrite:' + (taskId ?? 'initial'));
  const [feedback, setFeedback] = useState<RewriteFeedback | null>(null);
  const [pendingSave, setPendingSave] = useState<RewriteFeedback | null>(null);
  const [status, setStatus] = useState<'loading' | 'checking' | 'ready' | 'read-error' | 'check-error' | 'save-error' | 'login' | 'no-provider'>('loading');
  const [reload, setReload] = useState(0);
  const live = useRef(false);
  const busy = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    live.current = true;
    setStatus('loading');
    const url = new URL(endpoint);
    if (taskId) url.searchParams.set('taskId', taskId);
    fetch(url.href, { credentials: 'include', signal: controller.signal, cache: 'no-store',
      headers: { 'X-Pathmora-User': String(account) } })
      .then(async response => {
        if (controller.signal.aborted) return;
        if ([401, 403, 409].includes(response.status)) { setStatus('login'); return; }
        if (!response.ok) throw new Error('Could not read feedback');
        const { feedback } = await response.json();
        if (controller.signal.aborted) return;
        setFeedback(feedback);
        setPendingSave(null);
        setStatus('ready');
        try {
          if (feedback) {
            sessionStorage.removeItem(draftKey);
            return;
          }
          const draft = sessionStorage.getItem(draftKey);
          if (draft) {
            setPendingSave(parseRewriteFeedback(draft));
            setStatus('save-error');
          }
        } catch { /* Feedback can still be checked if the saved result is invalid or storage is unavailable. */ }
      }).catch(() => { if (!controller.signal.aborted) setStatus('read-error'); });
    return () => { live.current = false; controller.abort(); };
  }, [account, draftKey, endpoint, reload, taskId]);

  async function check() {
    if (busy.current) return;
    busy.current = true;
    setStatus('checking');
    try {
      if (!pendingSave && !hasUsableProvider()) { setStatus('no-provider'); return; }
      let candidate = pendingSave;
      if (!candidate) {
        try {
          candidate = trainingMode
            ? await checkLinkedTraining(trainingMode, sentence, answer, prompts, english, practiceLanguage)
            : await checkReaderRewrite(sentence, answer, english);
        }
        catch (error) {
          if (live.current) setStatus(isAiDisabledError(error) ? 'ready' : 'check-error');
          return;
        }
      }
      if (!live.current) return;
      setPendingSave(candidate);
      try { sessionStorage.setItem(draftKey, JSON.stringify(candidate)); } catch { /* Retain the result in this page. */ }
      const response = await fetch(endpoint, {
        method: 'PUT', credentials: 'include', signal: AbortSignal.timeout(12000),
        headers: { 'Content-Type': 'application/json', 'X-Pathmora-User': String(account) },
        body: JSON.stringify({ answer, taskId, feedback: candidate }),
      });
      if (!live.current) return;
      if ([401, 403, 409].includes(response.status)) { setStatus('login'); return; }
      if (!response.ok) throw new Error('Could not save feedback');
      const saved = await response.json();
      try { sessionStorage.removeItem(draftKey); } catch { /* The server has confirmed the result. */ }
      if (live.current) { setFeedback(saved.feedback); setPendingSave(null); setStatus('ready'); }
    } catch { if (live.current) setStatus('save-error'); }
    finally { busy.current = false; }
  }

  const reconnect = 'https://pathmora.cn/?' + new URLSearchParams({ product_return: location.href });
  const meaning = trainingMode
    ? { preserved: t('符合任务要求', 'Meets the task'), changed: t('内容需要调整', 'Content needs work'), unclear: t('内容不够明确', 'Content is unclear') }
    : { preserved: t('保留原意', 'Meaning preserved'), changed: t('原意有变化', 'Meaning changed'), unclear: t('原意是否保留不确定', 'Meaning unclear') };
  const title = trainingMode === 'writing' ? t('AI 短文点评', 'AI writing feedback')
    : trainingMode === 'dialogue' ? t('AI 对答点评', 'AI dialogue feedback') : t('AI 改写点评', 'AI rewrite feedback');
  const action = trainingMode === 'writing' ? t('检查短文', 'Check my paragraph')
    : trainingMode === 'dialogue' ? t('检查对答', 'Check my replies') : t('检查改写', 'Check my rewrite');
  return <div className="reader-sentence-assessment">
    <AiConsentDialog english={english} />
    {feedback ? <div role="status">
      <p><strong>{title}</strong> · {meaning[feedback.meaning]} · {feedback.expression === 'clear' ? t('表达清楚', 'Clear expression') : t('表达可改进', 'Expression needs work')}</p>
      <p>{feedback.tip}</p>
      <p>{trainingMode ? t('下次生成同一材料的计划时，系统会参考这次点评。', 'Your next plan for this material will take this feedback into account.') : t('生成计划时，明确自评优先；尚未自评时，待改进的点评可安排复习。', 'Your plan follows your self-assessment. If you skip it, feedback may suggest another review.')}</p>
    </div> : <>
      <p>{trainingMode ? t('检查内容、语法和表达。材料选段、题目和作答会发送给你设置的 AI 服务，费用按服务商计费。', 'Your configured AI service checks content, grammar and expression. It receives the passage, prompts and answer and may charge its own fees.') : t('使用你设置的 AI 服务检查原意和表达。原句与答案会发送给该服务，费用按服务商计费。', 'Your configured AI service checks meaning and wording. It receives the source sentence and your answer and may charge its own fees.')}</p>
      {status === 'loading' && <p role="status">{t('正在读取点评…', 'Loading feedback…')}</p>}
      {status === 'read-error' && <p role="alert">{t('暂时无法读取点评。', 'Could not load feedback.')} <button type="button" onClick={() => setReload(value => value + 1)}>{t('重新读取', 'Retry loading')}</button></p>}
      {status === 'no-provider' && <p role="status">{t('请先到 LinguaFlow 的「我的资料 → 模型设置」配置模型。', 'Set up a model in LinguaFlow under Profile → Model settings.')}</p>}
      {status === 'check-error' && <p role="alert">{t('暂未获得可用的点评，请重试。', 'No feedback was available. Please try again.')}</p>}
      {status === 'save-error' && <p role="alert">{t('点评未同步，可重试保存本次结果。', 'Feedback could not sync. Retry saving this result.')}</p>}
      {status === 'login' ? <p role="alert">{t('账号会话已变化。', 'Your account session changed.')} <a href={reconnect}>{t('重新连接 Pathmora', 'Reconnect to Pathmora')}</a></p>
        : !['loading', 'read-error'].includes(status) && <button type="button" disabled={status === 'checking'} onClick={() => void check()}>
            {pendingSave
              ? (status === 'checking' ? t('正在同步点评…', 'Syncing feedback…') : t('重试保存点评', 'Retry saving feedback'))
              : (status === 'checking' ? t('正在检查…', 'Checking…') : action)}
          </button>}
    </>}
  </div>;
}
