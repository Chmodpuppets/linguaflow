
import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import brandLogo from '../assets/brand/linguaflow-logo.png';
import { login, register, syncOnLogin, resolveSyncConflict } from '../services/communityService';

interface AuthGateProps {
  defaultUsername?: string;
  learningLanguage?: string;
}

// 线上版应用级登录门：未登录先见此页，登录/注册后才进 app。
// 开源版不渲染此组件（社区在「学习搭子」页内可选加入）。
const AuthGate: React.FC<AuthGateProps> = ({ defaultUsername = '', learningLanguage = 'en' }) => {
  const [mode, setMode] = useState<'register' | 'login'>(defaultUsername ? 'login' : 'register');
  const [username, setUsername] = useState(defaultUsername);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      if (mode === 'register') await register(username.trim(), password, learningLanguage);
      else await login(username.trim(), password);
      const result = await syncOnLogin();
      // 云端和本机各有一份不同数据：什么都不动，让用户选保留哪份
      if (result === 'conflict') {
        setConflict(true);
        setBusy(false);
        return;
      }
      if (result === 'restored') setMsg({ kind: 'ok', text: '已恢复云端数据，正在进入…' });
      else if (result === 'failed') setMsg({ kind: 'err', text: '登录成功，但暂时连不上云端，稍后会自动同步' });
      setTimeout(() => window.location.reload(), result === 'restored' ? 800 : 0);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : mode === 'register' ? '注册失败' : '登录失败' });
      setBusy(false);
    }
  };

  const resolve = async (choice: 'cloud' | 'local') => {
    setBusy(true);
    setMsg(null);
    try {
      await resolveSyncConflict(choice);
      setConflict(false);
      setMsg({ kind: 'ok', text: choice === 'cloud' ? '已用云端数据覆盖本机，正在进入…' : '已用本机数据覆盖云端，正在进入…' });
      setTimeout(() => window.location.reload(), 800);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '处理失败，请重试' });
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#07070e] flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          <img src={brandLogo} alt="LinguaFlow" className="h-12 mb-3" />
          <p className="text-xs text-muted">登录后学习数据存云端，换设备随时取回</p>
        </div>
        <div className="rounded-2xl border border-white/10 glass-panel p-4 md:p-6 space-y-3">
          <div className="flex rounded-lg bg-white/5 p-1 text-xs font-bold">
            <button
              onClick={() => { setMode('register'); setMsg(null); }}
              className={`flex-1 py-1.5 rounded-md ${mode === 'register' ? 'bg-neon text-white' : 'text-muted hover:text-white'}`}
            >
              注册
            </button>
            <button
              onClick={() => { setMode('login'); setMsg(null); }}
              className={`flex-1 py-1.5 rounded-md ${mode === 'login' ? 'bg-neon text-white' : 'text-muted hover:text-white'}`}
            >
              登录
            </button>
          </div>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="用户名"
            maxLength={24}
            className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-muted/50 focus:outline-none focus:border-neon/50"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={mode === 'register' ? '密码（至少 6 位）' : '密码'}
            onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
            className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-muted/50 focus:outline-none focus:border-neon/50"
          />
          <button
            onClick={() => void submit()}
            disabled={busy || !username.trim() || password.length < 6}
            className="w-full flex items-center justify-center gap-1.5 py-2.5 rounded-lg bg-neon text-white text-sm font-bold disabled:opacity-40 shadow-glow-sm"
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : mode === 'register' ? '注册并进入' : '登录'}
          </button>
          {conflict && (
            <div className="space-y-2 rounded-lg border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-100">
              <p>云端和这台设备各有一份不同的学习数据，只能保留一份。</p>
              <div className="flex gap-2">
                <button
                  onClick={() => void resolve('cloud')}
                  disabled={busy}
                  className="flex-1 py-2 rounded-md bg-white/10 hover:bg-white/20 disabled:opacity-40"
                >
                  用云端数据
                </button>
                <button
                  onClick={() => void resolve('local')}
                  disabled={busy}
                  className="flex-1 py-2 rounded-md bg-white/10 hover:bg-white/20 disabled:opacity-40"
                >
                  用本机数据
                </button>
              </div>
            </div>
          )}
          {msg && (
            <p className={`text-xs ${msg.kind === 'ok' ? 'text-green-300' : 'text-red-300'}`}>{msg.text}</p>
          )}
        </div>
        <p className="text-[11px] text-muted text-center mt-4">无需邮箱 · 数据可随时导出到本地</p>
      </div>
    </div>
  );
};

export default AuthGate;
