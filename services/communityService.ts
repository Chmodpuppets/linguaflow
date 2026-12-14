// ==================== 学习搭子社交 + 云同步（可选轻后端，无 AI，非实时）====================
// 定位：多邻国式「一起连胜」——服务器只存最小社交数据（昵称 / 好友关系 / streak），
// 无 AI、无实时推送：一切在「打开本页 / 点同步」时拉取。学习数据本体仍本地。
// feature flag：未配置服务器地址 = 纯本地模式，本模块函数前置校验抛错，UI 据此降级。

import { exportAllData, importAllData } from './storageService';

const KEY_SERVER = 'linguaflow_sync_server';
const KEY_TOKEN = 'linguaflow_sync_token';
const KEY_LAST = 'linguaflow_sync_last_at';

export interface FriendProfile {
  id: number;
  username: string;
  friendCode: string;
  language: string | null;
  streak: number;
  lastActiveDay: string | null;
}
export type MyProfile = FriendProfile;

export interface Nudge {
  id: number;
  fromUsername: string;
  createdAt: number;
}

export interface LeaderboardEntry {
  rank: number;
  username: string;
  streak: number;
  language: string | null;
  lastActiveDay: string | null;
}

// --- 服务器地址（feature flag 开关）---
export const getServerUrl = (): string => {
  try {
    const local = (localStorage.getItem(KEY_SERVER) || '').trim().replace(/\/+$/, '');
    if (local) return local;
  } catch {
    /* ignore */
  }
  // 线上版在构建时内置默认地址（process.env.COMMUNITY_URL 由 vite define 注入）；
  // 开源版该值为空，社区保持纯本地，用户可在界面自配或自托管。
  return (process.env.COMMUNITY_URL || '').trim().replace(/\/+$/, '');
};

// 当前发行版：online = 线上版（内置社区地址）；oss = 开源版
export const getAppEdition = (): 'online' | 'oss' =>
  (process.env.APP_EDITION || 'oss') === 'online' ? 'online' : 'oss';

export const setServerUrl = (url: string): void => {
  const clean = url.trim().replace(/\/+$/, '');
  if (clean) localStorage.setItem(KEY_SERVER, clean);
  else localStorage.removeItem(KEY_SERVER);
};

export const isCloudSyncEnabled = (): boolean => !!getServerUrl();

export const getToken = (): string | null => {
  try {
    return localStorage.getItem(KEY_TOKEN);
  } catch {
    return null;
  }
};

export const isRegistered = (): boolean => !!getToken();

export const getLastSyncAt = (): number | null => {
  try {
    const v = localStorage.getItem(KEY_LAST);
    return v ? Number(v) : null;
  } catch {
    return null;
  }
};

// 本地「今天」日期串（YYYY-MM-DD，按设备本地时区）
export const todayString = (): string => {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};

// 统一请求：自动带 Bearer token，把服务端错误透出
async function api<T = unknown>(path: string, opts: RequestInit = {}): Promise<T> {
  const base = getServerUrl();
  if (!base) throw new Error('未配置服务器地址');
  const token = getToken();
  const res = await fetch(`${base}${path}`, {
    ...opts,
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* ignore non-JSON */
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error;
    throw new Error(msg || `请求失败（${res.status}）`);
  }
  return data as T;
}

// --- 身份 ---
export const register = async (username: string, password: string, language: string): Promise<MyProfile> => {
  const data = await api<{ token: string } & MyProfile>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password, language }),
  });
  localStorage.setItem(KEY_TOKEN, data.token);
  return data;
};

export const login = async (username: string, password: string): Promise<MyProfile> => {
  const data = await api<{ token: string } & MyProfile>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
  localStorage.setItem(KEY_TOKEN, data.token);
  return data;
};

// 换服务器 / 退出登录：清除本机身份与同步记录（不碰学习数据）
export const resetCloudIdentity = (): void => {
  localStorage.removeItem(KEY_TOKEN);
  localStorage.removeItem(KEY_LAST);
};

// 修改密码
export const changePassword = async (oldPassword: string, newPassword: string): Promise<void> => {
  await api('/me/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) });
};

// 注销账号：服务器删除账号 + 脱敏日志；本地清除身份
export const deleteAccount = async (): Promise<void> => {
  await api('/me', { method: 'DELETE' });
  resetCloudIdentity();
};

// 意见反馈
export const submitFeedback = async (kind: string, content: string, contact: string): Promise<void> => {
  await api('/feedback', { method: 'POST', body: JSON.stringify({ kind, content, contact }) });
};

// --- 我的状态同步（打开页面时 push）---
export const pushMyStatus = async (streak: number, language: string): Promise<MyProfile> => {
  return api<MyProfile>('/me', {
    method: 'PUT',
    body: JSON.stringify({ streak, language, lastActiveDay: todayString() }),
  });
};

// --- 好友 ---
export const listFriends = (): Promise<FriendProfile[]> => api('/friends');

export const addFriend = (friendCode: string): Promise<{ ok: boolean; friend: FriendProfile }> =>
  api('/friends', { method: 'POST', body: JSON.stringify({ friendCode: friendCode.trim().toUpperCase() }) });

export const removeFriend = (id: number): Promise<{ ok: boolean }> => api(`/friends/${id}`, { method: 'DELETE' });

export const nudgeFriend = (id: number): Promise<{ ok: boolean }> => api(`/friends/${id}/nudge`, { method: 'POST' });

// --- 提醒 ---
export const listNudges = (): Promise<Nudge[]> => api('/nudges');
export const clearNudges = (): Promise<{ ok: boolean }> => api('/nudges', { method: 'DELETE' });

// --- 排行榜（公开）---
export const listLeaderboard = (limit = 20): Promise<LeaderboardEntry[]> =>
  api(`/leaderboard?limit=${limit}`);

// 共同连胜：双方今天都活跃才计，取二者 streak 较小值（用各自 last_active_day 对齐"今天"）
export const computeCommonStreak = (
  myStreak: number,
  myLastDay: string | null,
  friendStreak: number,
  friendLastDay: string | null,
  today: string
): number => {
  if (!myLastDay || !friendLastDay) return 0;
  if (myLastDay !== today || friendLastDay !== today) return 0;
  return Math.min(myStreak, friendStreak);
};

// --- 整包备份（可选，复用 exportAllData / importAllData）---
export const syncToCloud = async (): Promise<number> => {
  // 上传前抹掉 API Key：云端只存「用哪个模型」，密钥永远留在本机
  const data = buildCloudSyncPayload(await exportAllData());
  const meta = await api<{ ok: boolean; updatedAt: number }>('/sync', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  const at = meta.updatedAt ?? Date.now();
  localStorage.setItem(KEY_LAST, String(at));
  return at;
};

export const syncFromCloud = async (): Promise<number> => {
  const meta = await api<{ blob: unknown; updatedAt: number }>('/sync');
  let localAi: string | null = null;
  try { localAi = localStorage.getItem(AI_CONFIG_KEY); } catch { /* ignore */ }
  await importAllData(meta.blob);
  // 云端那份不含 Key：覆盖后把本机原有的 Key 补回去，免得用户每次同步都要重填
  try {
    const merged = mergeAiSecrets(localStorage.getItem(AI_CONFIG_KEY), localAi);
    if (merged) localStorage.setItem(AI_CONFIG_KEY, merged);
  } catch { /* 存储不可用时保持导入结果 */ }
  const at = meta.updatedAt ?? Date.now();
  localStorage.setItem(KEY_LAST, String(at));
  return at;
};

// ==================== 自动同步（线上版：登录自动拉取 + 学习后自动推送）====================
// 开源版（无服务器/未登录）自动 no-op，零开销。

const hashString = (s: string): string => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
};

let lastPushedHash = '';
let autoSyncStarted = false;
// 登录后发现「云端 / 本机各有一份不同数据」时暂停自动推送，等用户选完再恢复。
// 否则 30 秒定时器会在用户还在犹豫时把本机数据推上去，悄悄覆盖云端。
let autoPushPaused = false;

type Backup = Awaited<ReturnType<typeof exportAllData>>;
const AI_CONFIG_KEY = 'linguaflow_ai_config';

/**
 * 备份里除「导出时间」以外的内容。
 *
 * `exportAllData()` 每次都会写新的 `exportedAt`，直接哈希整包的话同一份数据
 * 每次算出来都不一样 → 「只在有变更时推送」彻底失效，登录用户开着页面就每 30 秒
 * 全量上传一次（2026-12-14 审查发现）。哈希与对比都必须先剔除这个字段。
 */
const stablePart = (data: Backup): Omit<Backup, 'exportedAt'> => {
  const { exportedAt: _ignored, ...rest } = data;
  return rest;
};

/** 内容哈希：同一份数据永远得到同一个值。 */
export const stableSyncHash = (data: Backup): string => hashString(JSON.stringify(stablePart(data)));

/**
 * 抹掉模型配置里的 API Key。
 * 云端只需要知道「用哪个模型」，密钥永远不上传（用户自填的厂商 Key 属于本机）。
 * 返回 null = 这份配置读不懂，整键不上传（宁可少同步一项，也不把不可读的内容传上去）。
 */
export const redactAiSecrets = (raw: string | null): string | null => {
  if (!raw) return raw;
  try {
    const cfg = JSON.parse(raw);
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
    const out: Record<string, unknown> = { ...(cfg as Record<string, unknown>) };
    // 不按 provider 白名单遍历：以后新增 provider 忘了登记，Key 也会被清掉
    for (const [key, value] of Object.entries(out)) {
      if (value && typeof value === 'object' && !Array.isArray(value)
        && typeof (value as { apiKey?: unknown }).apiKey === 'string') {
        out[key] = { ...(value as object), apiKey: '' };
      }
    }
    return JSON.stringify(out);
  } catch {
    return null;
  }
};

/** 云端那份不含 Key：拉取覆盖后，把本机原有的 Key 补回去。 */
export const mergeAiSecrets = (incoming: string | null, local: string | null): string | null => {
  if (!incoming || !local) return incoming;
  let inc: Record<string, unknown>;
  let loc: Record<string, unknown>;
  try {
    inc = JSON.parse(incoming);
    loc = JSON.parse(local);
  } catch {
    return local; // 云端那份读不懂 → 保住本机原配置
  }
  if (!inc || typeof inc !== 'object' || Array.isArray(inc)) return local;
  if (!loc || typeof loc !== 'object' || Array.isArray(loc)) return incoming;
  const out: Record<string, unknown> = { ...inc };
  let changed = false;
  for (const [key, value] of Object.entries(loc)) {
    const localKey = (value as { apiKey?: unknown } | null)?.apiKey;
    const target = out[key] as { apiKey?: unknown } | undefined;
    if (typeof localKey === 'string' && localKey.trim() && target && typeof target === 'object'
      && !(typeof target.apiKey === 'string' && target.apiKey.trim())) {
      out[key] = { ...(target as object), apiKey: localKey };
      changed = true;
    }
  }
  return changed ? JSON.stringify(out) : incoming;
};

/** 上传给云端的载荷：本地全量备份，但不含任何 API Key。 */
export const buildCloudSyncPayload = (data: Backup): Backup => {
  if (!(AI_CONFIG_KEY in data.localStorage)) return data;
  const next = { ...data.localStorage };
  const cleaned = redactAiSecrets(next[AI_CONFIG_KEY] ?? null);
  if (cleaned === null) delete next[AI_CONFIG_KEY];
  else next[AI_CONFIG_KEY] = cleaned;
  return { ...data, localStorage: next };
};

const currentHash = async (): Promise<string> => {
  try {
    return stableSyncHash(await exportAllData());
  } catch {
    return '';
  }
};

/**
 * 登录 / 注册后的同步决策。
 * - 云端没数据 → 把本机推上去（首次上传）
 * - 云端有数据、本机是空的（或两份内容一致）→ 拉取恢复
 * - 云端和本机各有一份**不同**的数据 → 什么都不动，返回 'conflict'，由用户选保留哪份。
 *   （旧实现无条件「云端覆盖本机」，多设备登录可能把本机新进度冲掉。）
 * - 网络等错误 → 什么都不动，返回 'failed'（自动推送继续，下次定时器重试）
 */
export type LoginSyncResult = 'restored' | 'uploaded' | 'conflict' | 'failed';

const hasLocalData = (): boolean => {
  try {
    return !!localStorage.getItem('linguaflow_user');
  } catch {
    return false;
  }
};

export const syncOnLogin = async (): Promise<LoginSyncResult> => {
  let snapshot: { blob: unknown; updatedAt: number } | null = null;
  try {
    snapshot = await api<{ blob: unknown; updatedAt: number }>('/sync');
  } catch (e) {
    if (!(e instanceof Error && /no data/i.test(e.message))) {
      // 网络等其它错误：不动任何数据，也不暂停自动推送（下次定时器会重试）
      lastPushedHash = await currentHash();
      return 'failed';
    }
  }

  if (!snapshot) {
    try {
      await syncToCloud();
    } catch {
      /* ignore */
    }
    lastPushedHash = await currentHash();
    return 'uploaded';
  }

  if (hasLocalData()) {
    try {
      const localHash = stableSyncHash(buildCloudSyncPayload(await exportAllData()));
      const cloud = snapshot.blob as Backup;
      const cloudHash = cloud && typeof cloud === 'object' && cloud.localStorage
        ? stableSyncHash(cloud)
        : '';
      if (!cloudHash || cloudHash !== localHash) {
        autoPushPaused = true; // 用户选之前不许自动推送，否则会悄悄覆盖云端
        return 'conflict';
      }
    } catch {
      /* 本机数据读不出来 → 按「本机为空」处理，直接恢复云端 */
    }
  }

  await syncFromCloud();
  lastPushedHash = await currentHash();
  return 'restored';
};

/** 用户在冲突提示里选好之后调用：保留云端（覆盖本机）或保留本机（覆盖云端）。 */
export const resolveSyncConflict = async (choice: 'cloud' | 'local'): Promise<void> => {
  if (choice === 'cloud') await syncFromCloud();
  else await syncToCloud();
  lastPushedHash = await currentHash();
  autoPushPaused = false;
};

// 数据变更后自动推送（幂等：仅当内容哈希变化才推）
export const pushIfDirty = async (): Promise<void> => {
  if (!isRegistered()) return; // 未登录不推送
  if (autoPushPaused) return; // 登录时发现两份数据冲突，等用户决定
  try {
    const hash = await currentHash();
    if (hash && hash !== lastPushedHash) {
      lastPushedHash = hash;
      await syncToCloud();
    }
  } catch {
    /* 静默：同步失败不影响使用 */
  }
};

// 应用启动时调用一次：为（可能稍后才登录的）用户开启自动同步
export const startAutoSync = (): void => {
  if (autoSyncStarted) return;
  autoSyncStarted = true;
  setInterval(() => {
    void pushIfDirty();
  }, 30000);
  const flush = () => {
    void pushIfDirty();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  window.addEventListener('pagehide', flush);
};
