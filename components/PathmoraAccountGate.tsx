import React, { useEffect, useState } from 'react';

import { ArrowRight } from 'lucide-react';
import './PathmoraAccountGate.css';
import flowLogo from '../assets/brand/linguaflow-icon.png';

type AccountStatus = 'loading' | 'allowed' | 'login' | 'unavailable';

export default function PathmoraAccountGate({ children, english = false, recheckOnReturn = false }: { english?: boolean; recheckOnReturn?: boolean; children: React.ReactNode | ((account: number) => React.ReactNode) }) {
  const [status, setStatus] = useState<AccountStatus>('loading');
  const [account, setAccount] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let pending: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function verify() {
      if (pending) return;
      const controller = new AbortController();
      pending = controller;
      // 10 秒超时用「自己的定时器 + 标记」实现，不用 AbortSignal.any：
      // Safari < 17.4 / Firefox < 124 没有这个 API，会直接抛错 → 整个线上版卡在「无法验证账号」。
      // 超时必须落到 'unavailable'（可重试），不能停在 'loading'。
      let timedOut = false;
      timer = setTimeout(() => { timedOut = true; controller.abort(); }, 10000);
      // 请求被取消时：若是超时 → 显示「无法验证，可重试」；若是卸载 / 切后台 → 什么都不做
      const cancelled = () => {
        if (!controller.signal.aborted) return false;
        if (timedOut) setStatus('unavailable');
        return true;
      };
      setStatus('loading');
      try {
        const response = await fetch('https://pathmora.cn/api/product-account/me', {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (cancelled()) return;
        if (response.ok) {
          const { user } = await response.json();
          if (cancelled()) return;
          if (!Number.isSafeInteger(user?.id) || user.id <= 0) throw Error('Invalid account');
          setAccount(user.id);
          setStatus('allowed');
        } else if (response.status === 401 || response.status === 403) {
          setAccount(null);
          setStatus('login');
        } else {
          setStatus('unavailable');
        }
      } catch {
        if (timedOut || !controller.signal.aborted) setStatus('unavailable');
      } finally {
        clearTimeout(timer);
        if (pending === controller) pending = null;
      }
    }

    function verifyWhenVisible() {
      if (document.visibilityState === 'visible') void verify();
    }

    function visibilityChanged() {
      if (document.visibilityState === 'hidden') {
        pending?.abort();
        pending = null;
        setStatus('loading');
      } else {
        verifyWhenVisible();
      }
    }

    function pageShown(event: PageTransitionEvent) {
      if (event.persisted) verifyWhenVisible();
    }

    void verify();
    if (recheckOnReturn) {
      window.addEventListener('focus', verifyWhenVisible);
      window.addEventListener('pageshow', pageShown);
      document.addEventListener('visibilitychange', visibilityChanged);
    }
    return () => {
      clearTimeout(timer);
      pending?.abort();
      window.removeEventListener('focus', verifyWhenVisible);
      window.removeEventListener('pageshow', pageShown);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [attempt, recheckOnReturn]);

  const workspace = account === null ? null : typeof children === 'function' ? children(account) : children;
  if (!recheckOnReturn && status === 'allowed') return <>{workspace}</>;
  const login = new URL('https://pathmora.cn/');
  login.searchParams.set('product_return', location.href);

  const statusScreen = (
    <main className="product-account" aria-labelledby="product-account-title">
      <div className="product-account__layout">
        <header className="product-account__brand">
          <img className="product-account__logo" src={flowLogo} width="76" height="76" alt="" />
          <h1 id="product-account-title">LinguaFlow</h1>
          <p>{english ? 'Language practice and vocabulary' : '语言练习 · 词汇积累'}</p>
        </header>
        <section className="product-account__access" aria-labelledby="product-account-access">
          <h2 id="product-account-access">{english ? 'Sign in or register' : '登录或注册'}</h2>
          <p>{english ? 'Continue with a Pathmora account. New learners need an invite code.' : '使用 Pathmora 账号继续。新用户凭邀请码注册。'}</p>
          <div className="product-account__action">
            {status === 'loading' && <span className="product-account__status" role="status">{english ? 'Checking your account…' : '正在检查登录状态…'}</span>}
            {status === 'login' && (
              <a className="product-account__button" href={login.href}>
                {english ? 'Continue with Pathmora' : '使用 Pathmora 账号继续'} <ArrowRight size={19} aria-hidden="true" />
              </a>
            )}
            {status === 'unavailable' && (
              <>
                <p className="product-account__error" role="alert">{english ? 'Could not verify your account. Please try again.' : '暂时无法验证账号，请重试。'}</p>
                <button className="product-account__button" type="button" onClick={() => {
                  setStatus('loading');
                  setAttempt(value => value + 1);
                }}>{english ? 'Retry account check' : '重新验证'} <ArrowRight size={19} aria-hidden="true" /></button>
              </>
            )}
          </div>
        </section>
      </div>
    </main>
  );

  if (!recheckOnReturn) return statusScreen;
  return <>
    {account !== null && <div key={account} inert={status !== 'allowed'} hidden={status !== 'allowed'}>{workspace}</div>}
    {status !== 'allowed' && statusScreen}
  </>;

}
