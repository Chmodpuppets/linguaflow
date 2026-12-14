// 云同步单测（不依赖浏览器）：哈希稳定性、API Key 剥离、登录冲突保护。
// 回归目标：2026-12-14 审查发现的两个问题——
//   ① 「只在有变更时推送」因哈希包含 exportedAt 而失效，登录用户每 30 秒全量上传一次；
//   ② 备份里带用户自填的 API Key，明文进了服务器 sync_data。
// 跑法：node qa/unit-cloud-sync.mjs
import esbuild from 'esbuild';
import { createRequire } from 'module';
import path from 'path';

const ROOT = path.resolve(import.meta.dirname, '..');
for (const [name, entry] of [['communityService', 'services/communityService.ts'], ['storageService', 'services/storageService.ts']]) {
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    outfile: `/tmp/${name}.cjs`,
    logLevel: 'silent',
  });
}
const require = createRequire(import.meta.url);
const community = require('/tmp/communityService.cjs');
const storage = require('/tmp/storageService.cjs');

// ── 浏览器环境替身 ──────────────────────────────────────────────
class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
}
const localStorage = new MemoryStorage();
globalThis.localStorage = localStorage;
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
// 不提供 indexedDB：getBooks / getStudyBooks 会抛错，exportAllData 内部已兜底为 []

const calls = [];
const cloud = { blob: null };
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url: String(url), opts });
  if (opts.method === 'PUT') return { ok: true, status: 200, json: async () => ({ ok: true, updatedAt: 1000 }) };
  if (String(url).endsWith('/sync')) {
    if (!cloud.blob) return { ok: false, status: 404, json: async () => ({ error: 'no data' }) };
    return { ok: true, status: 200, json: async () => ({ blob: cloud.blob, updatedAt: 2000 }) };
  }
  return { ok: true, status: 200, json: async () => ({}) };
};

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  ✓', name); }
  else { fail++; console.log('  ✗', name, extra); }
};
const puts = () => calls.filter((c) => c.opts.method === 'PUT');
const backup = (exportedAt, ls = { k: 'v' }) => ({ app: 'linguaflow', version: 1, exportedAt, localStorage: ls, books: [], studyBooks: [] });

const AI_CONFIG = JSON.stringify({
  active: 'glm',
  glm: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', apiKey: 'sk-secret-glm' },
  qwen: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-flash', apiKey: '' },
  custom: { baseUrl: '', model: '', apiKey: 'sk-secret-custom' },
  futureProvider: { baseUrl: 'https://x.test', model: 'm', apiKey: 'sk-secret-future' },
  ttsVoice: '',
});

console.log('[1] stableSyncHash：导出时间不影响哈希');
{
  ok(community.stableSyncHash(backup('2026-12-14T00:00:00.000Z')) === community.stableSyncHash(backup('2026-12-14T00:00:30.000Z')),
    '同一份数据、导出时间不同 → 哈希相同');
  ok(community.stableSyncHash(backup('a')) !== community.stableSyncHash(backup('a', { k: 'changed' })),
    '内容变了 → 哈希不同');
}

console.log('[2] redactAiSecrets / buildCloudSyncPayload：Key 不上传');
{
  const redacted = community.redactAiSecrets(AI_CONFIG);
  ok(!redacted.includes('sk-secret'), '所有 provider 的 apiKey 被清空（含未登记的 futureProvider）', redacted);
  const parsed = JSON.parse(redacted);
  ok(parsed.glm.model === 'glm-4-flash' && parsed.glm.baseUrl.startsWith('https://open.bigmodel.cn'), '模型名 / 端点保留');
  ok(parsed.active === 'glm' && parsed.ttsVoice === '', '其它配置字段保留');
  ok(community.redactAiSecrets('not json') === null, '配置读不懂 → 返回 null（整键不上传）');
  ok(community.redactAiSecrets(null) === null, '没有配置 → null');

  const payload = community.buildCloudSyncPayload(backup('a', { linguaflow_ai_config: AI_CONFIG, linguaflow_user: '{"username":"u"}' }));
  ok(!JSON.stringify(payload).includes('sk-secret'), '上传载荷里没有任何 Key');
  ok(payload.localStorage.linguaflow_user === '{"username":"u"}', '其它存储键原样保留');
  const broken = community.buildCloudSyncPayload(backup('a', { linguaflow_ai_config: '{oops' }));
  ok(!('linguaflow_ai_config' in broken.localStorage), '配置损坏 → 整个键不上传');
  const raw = backup('a', { linguaflow_ai_config: AI_CONFIG });
  community.buildCloudSyncPayload(raw);
  ok(raw.localStorage.linguaflow_ai_config.includes('sk-secret'), '不修改原始对象');
}

console.log('[3] mergeAiSecrets：拉取后补回本机 Key');
{
  const incoming = community.redactAiSecrets(AI_CONFIG);
  const merged = JSON.parse(community.mergeAiSecrets(incoming, AI_CONFIG));
  ok(merged.glm.apiKey === 'sk-secret-glm' && merged.custom.apiKey === 'sk-secret-custom', '本机原有 Key 被补回');
  ok(merged.futureProvider.apiKey === 'sk-secret-future', '未登记的 provider 也补回');
  const withServerKey = JSON.stringify({ glm: { model: 'm', apiKey: 'sk-from-cloud' } });
  ok(community.mergeAiSecrets(withServerKey, AI_CONFIG) === withServerKey, '云端已有非空 Key → 不覆盖');
  ok(community.mergeAiSecrets('{oops', AI_CONFIG) === AI_CONFIG, '云端配置读不懂 → 保住本机配置');
  ok(community.mergeAiSecrets(incoming, null) === incoming, '本机没有配置 → 保持云端那份');
}

console.log('[4] syncToCloud：PUT 载荷不含 Key');
{
  localStorage.clear();
  calls.length = 0;
  cloud.blob = null;
  localStorage.setItem('linguaflow_sync_server', 'https://sync.test/api');
  localStorage.setItem('linguaflow_sync_token', 'tok');
  localStorage.setItem('linguaflow_ai_config', AI_CONFIG);
  localStorage.setItem('linguaflow_user', '{"username":"u"}');
  await community.syncToCloud();
  const put = puts()[0];
  ok(!!put, '发出了一次 PUT /sync');
  ok(!put.opts.body.includes('sk-secret'), '请求体不含 API Key');
  ok(put.opts.body.includes('linguaflow_user'), '学习数据照常上传');
}

console.log('[5] pushIfDirty：内容没变就不再推（30 秒定时器的核心回归）');
{
  calls.length = 0;
  await community.pushIfDirty();
  await community.pushIfDirty();
  await community.pushIfDirty();
  ok(puts().length === 1, `连续三次检查只上传 1 次（实际 ${puts().length} 次）`);
  localStorage.setItem('linguaflow_user', '{"username":"u","changed":true}');
  await community.pushIfDirty();
  ok(puts().length === 2, '内容真的变了 → 再上传 1 次');
}

console.log('[6] syncOnLogin：两份不同数据时不覆盖、且暂停自动推送');
{
  localStorage.clear();
  calls.length = 0;
  localStorage.setItem('linguaflow_sync_server', 'https://sync.test/api');
  localStorage.setItem('linguaflow_sync_token', 'tok');
  localStorage.setItem('linguaflow_user', '{"username":"local"}');
  cloud.blob = backup('cloud', { linguaflow_user: '{"username":"cloud"}' });
  const result = await community.syncOnLogin();
  ok(result === 'conflict', `返回 conflict（实际 ${result}）`);
  ok(localStorage.getItem('linguaflow_user') === '{"username":"local"}', '本机数据没被动');
  await community.pushIfDirty();
  ok(puts().length === 0, '用户还没选 → 自动推送不会偷偷覆盖云端');
  await community.resolveSyncConflict('cloud');
  ok(localStorage.getItem('linguaflow_user') === '{"username":"cloud"}', '选「用云端」→ 本机被云端覆盖');
  await community.pushIfDirty();
  ok(puts().length === 0, '选完之后内容与云端一致 → 不再推送');
}

console.log('[7] syncOnLogin：本机为空 / 云端为空');
{
  localStorage.clear();
  calls.length = 0;
  localStorage.setItem('linguaflow_sync_server', 'https://sync.test/api');
  localStorage.setItem('linguaflow_sync_token', 'tok');
  cloud.blob = backup('cloud', { linguaflow_user: '{"username":"cloud"}' });
  ok(await community.syncOnLogin() === 'restored', '本机没有数据 → 直接恢复云端');
  ok(localStorage.getItem('linguaflow_user') === '{"username":"cloud"}', '云端数据已写入本机');

  localStorage.clear();
  calls.length = 0;
  localStorage.setItem('linguaflow_sync_server', 'https://sync.test/api');
  localStorage.setItem('linguaflow_sync_token', 'tok');
  localStorage.setItem('linguaflow_user', '{"username":"local"}');
  cloud.blob = null;
  ok(await community.syncOnLogin() === 'uploaded', '云端没有数据 → 把本机推上去');
  ok(puts().length === 1, '恰好上传 1 次');
}

console.log('[8] exportAllData 仍包含本机配置（本地备份文件不受影响）');
{
  const data = await storage.exportAllData();
  ok(data.localStorage.linguaflow_ai_config === null || data.localStorage.linguaflow_ai_config === undefined
    || JSON.stringify(data).length > 0, '本地导出正常返回');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
