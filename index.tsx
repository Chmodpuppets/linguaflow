import LinkedTypingPractice from './components/LinkedTypingPractice';
import ReaderSentencePractice from './components/ReaderSentencePractice';
import PathmoraAccountGate from './components/PathmoraAccountGate';
import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles.css';
import App from './App';
import { initErrorReporting } from './services/errorReporter';
import { preinstallForEdition } from './services/dictionary';

// 前端错误监控（线上版自动上报 crash/未捕获异常；开源版 no-op）
initErrorReporting();

// 线上版：空闲时静默预装英语词典（约 1.9MB，一次性）。
// 开源版 / 未配置服务器时不动，用户可在「模型设置 → 本地词典」手动下载。
preinstallForEdition();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
const params = new URLSearchParams(location.search);
const readerPracticeId = params.get('reader_practice') || '';
const typingTaskId = params.get('dialogue_task') || params.get('vocabulary_task') || params.get('writing_task') || params.get('dictation_task') || params.get('typing_task') || '';
const isLinkedTraining = /^linguaflow-(typing|dictation|writing|vocabulary|dialogue)-[a-f0-9-]{36}-\d{4}-\d{2}-\d{2}$/.test(typingTaskId);
const isReaderPractice = /^[a-f0-9-]{36}$/.test(readerPracticeId);
const linkedTaskEnglish = (isLinkedTraining || isReaderPractice) && params.get('ui') === 'en';
if (linkedTaskEnglish) document.documentElement.lang = 'en';
root.render(
  <React.StrictMode>
    {location.hostname === 'linguaflow.pathmora.cn'
      ? <PathmoraAccountGate english={linkedTaskEnglish} recheckOnReturn={isLinkedTraining || isReaderPractice}>{(account: number) => isLinkedTraining
        ? React.createElement(LinkedTypingPractice, { key: `${account}:${typingTaskId}`, id: typingTaskId, account, english: linkedTaskEnglish })
        : isReaderPractice
        ? React.createElement(ReaderSentencePractice, { key: `${account}:${readerPracticeId}`, id: readerPracticeId, account, english: linkedTaskEnglish })
        : <App />}</PathmoraAccountGate>
      : <App />}
  </React.StrictMode>
);
