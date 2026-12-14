// 统一身份桥接：以 pathmora 账号为准。
// linguaflow 本地 token 优先（向后兼容）；本地未命中时把 Bearer token 交给
// pathmora /auth/me 校验（服务端调用，5s 超时 + 5min 缓存），映射/创建影子用户。
// 开关 ENABLE_PATHMORA_IDP（默认开，置 0 可回退）；PATHMORA_API_BASE 可覆盖。
import { getUserByExternal, createExternalUser } from './db';

const BASE = process.env.PATHMORA_API_BASE || 'https://www.pathmora.cn/api';
const ENABLED = (process.env.ENABLE_PATHMORA_IDP ?? '1') !== '0';
const TTL = 5 * 60 * 1000;
const cache = new Map<string, { id: string; name: string; exp: number }>();

async function verify(token: string) {
  const hit = cache.get(token);
  if (hit && hit.exp > Date.now()) return hit;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`${BASE}/auth/me`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
    if (!res.ok) return null;
    // 类型标注：线上用 tsx 直跑不做类型检查，补上后仓库 `tsc --noEmit` 才能过
    const body = await res.json().catch(() => null) as
      { user?: { id?: string | number | null; email?: string; username?: string; name?: string } | null } | null;
    const u = body?.user;
    const id = u?.id != null ? String(u.id) : null;
    if (!id) return null;
    const entry = { id, name: String(u?.email || u?.username || u?.name || ''), exp: Date.now() + TTL };
    cache.set(token, entry);
    if (cache.size > 500) cache.clear();
    return entry;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export async function resolvePathmoraUser(token: string): Promise<ReturnType<typeof getUserByExternal>> {
  if (!ENABLED || !token) return undefined;
  const v = await verify(token);
  if (!v) return undefined;
  return getUserByExternal('pathmora', v.id) ?? createExternalUser('pathmora', v.id, v.name);
}
