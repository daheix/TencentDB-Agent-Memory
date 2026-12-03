/**
 * llm-models.test.ts — 面板 LLM 多模型配置路由（/api/v1/llm/models*）全量测试
 *
 * 覆盖用例（API-01 ~ API-18）：
 *   API-01 GET 模型列表：llm-models.json 存在 → 返回掩码配置 + core 状态
 *   API-02 GET 模型列表：文件不存在 → 默认空列表
 *   API-03 GET 模型列表：非法条目（缺 model）被过滤
 *   API-04 POST 保存：合法输入 → 写 json + 渲染 yaml + 返回成功
 *   API-05 POST 保存：空模型列表 → 400
 *   API-06 POST 保存：模型缺 model 字段 → 400
 *   API-07 POST 保存：tdai-gateway.yaml 不存在 → 404
 *   API-08 POST 探测：model 为空 → 400
 *   API-09 探测成功：目录命中 + chat 成功 → available/inCatalog/capability
 *   API-10 探测目录未命中：/models 无该模型 → available:false, inCatalog:false
 *   API-11 探测 401：目录 401 → error 含 HTTP 401
 *   API-12 探测网络失败：fetch 抛错 → error 含 失败 字样
 *   API-13 apiKey ${VAR} 环境变量替换：yaml 顶层 ${TEST_PROBE_KEY} → 请求带替换值
 *   API-14 apiKey 回退：请求不带 key → 回退顶层 llm.apiKey
 *   API-15 baseUrl 回退：请求不带 baseUrl → 用顶层 llm.baseUrl
 *   API-16 未配置 baseUrl → 明确错误
 *   API-17 请求体 apiKey 含掩码 **** → 视为未提供，回退顶层
 *   API-18 maskKey：短 key 全掩 / 长 key 前4****后4（经 GET 接口验证）
 *
 * 隔离策略：
 *   - HOME 指向临时目录（llm-models.json 落临时区，模块须在 stubEnv 后动态 import）
 *   - node:child_process.execSync 全 mock（防真实 systemctl 重启 core）
 *   - 全局 fetch 按用例 stub（探测请求走 mock）
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Hono } from 'hono';

// ---- execSync 全 mock：防真实 systemctl 命令 ----
vi.mock('node:child_process', () => ({
  execSync: vi.fn((cmd: string) => {
    if (cmd.includes('is-active')) return 'active\n';
    return '';
  }),
}));

const TMP = mkdtempSync(join(tmpdir(), 'llm-models-test-'));

/** 测试用 tdai-gateway.yaml 的顶层 llm 段（供 baseUrl/apiKey 回退用）。 */
function writeGatewayYaml(baseUrl?: string, apiKey?: string) {
  const lines = ['llm:'];
  if (baseUrl !== undefined) lines.push(`  baseUrl: "${baseUrl}"`);
  if (apiKey !== undefined) lines.push(`  apiKey: "${apiKey}"`);
  lines.push('  models:');
  lines.push('    - model: "A"');
  const p = join(TMP, 'tdai-gateway.yaml');
  writeFileSync(p, lines.join('\n') + '\n', 'utf8');
  return p;
}

let app: Hono;
let gatewayPath: string;

/** 构造最小 deps（路由只使用 config.llmConfigPath 与 logger）。 */
function makeDeps(llmConfigPath: string) {
  return {
    config: { llmConfigPath },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  } as any;
}

/** 注册路由并返回挂载好的 Hono 应用。 */
async function buildApp(yamlPath: string): Promise<Hono> {
  vi.stubEnv('HOME', TMP);
  const mod = await import('../src/panel/http/routes/llm-models.js');
  const a = new Hono();
  mod.registerLlmModelsRoutes(a, makeDeps(yamlPath));
  return a;
}

/** 构造 fetch mock：按 url 匹配返回目录/对话响应；记录 Authorization header。 */
function makeProbeFetch(opts: {
  catalogStatus?: number; // /models 响应码（默认 200）
  chatStatus?: number; // /chat/completions 响应码（默认 200）
  catalogModels?: Array<Record<string, unknown>>;
  throwOn?: 'models' | 'chat' | 'all'; // 模拟网络层抛错
}) {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ url, headers });
    if (opts.throwOn === 'all' || opts.throwOn === (url.includes('/models') ? 'models' : 'chat')) {
      throw new TypeError('fetch failed');
    }
    const status = url.includes('/models') ? (opts.catalogStatus ?? 200) : (opts.chatStatus ?? 200);
    const body = url.includes('/models')
      ? JSON.stringify({ data: opts.catalogModels ?? [] })
      : JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] });
    return new Response(body, { status, headers: { 'content-type': 'application/json' } });
  });
  return { fetchMock, seen };
}

beforeAll(async () => {
  gatewayPath = writeGatewayYaml('http://127.0.0.1:3425/v1', '${TEST_PROBE_KEY}');
  app = await buildApp(gatewayPath);
});

afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

beforeEach(() => {
  vi.stubEnv('HOME', TMP);
  // 清空测试期写入的 llm-models.json
  const json = join(TMP, '.memory-tencentdb', 'llm-models.json');
  if (existsSync(json)) rmSync(json);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('/llm/models 路由', () => {
  it('API-01: GET 模型列表——json 存在 → 返回掩码配置 + core 状态', async () => {
    const dir = join(TMP, '.memory-tencentdb');
    mkdirSyncSafe(dir);
    writeFileSync(
      join(dir, 'llm-models.json'),
      JSON.stringify({
        failoverThreshold: 3,
        models: [
          { model: 'A', baseUrl: 'http://a.test/v1', apiKey: 'abcdefghijklmn', maxTokens: 4096, timeoutMs: 30000 },
          { model: 'B', baseUrl: 'http://b.test/v1', apiKey: 'short' },
        ],
      }),
      'utf8',
    );
    const res = await app.request('/llm/models');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.code).toBe(0);
    expect(body.data.config.failoverThreshold).toBe(3);
    expect(body.data.config.models).toHaveLength(2);
    // API-18: 掩码规则（同时在此用例验证）
    expect(body.data.config.models[0].apiKey).toBe('abcd****klmn'); // 前4****后4
    expect(body.data.config.models[1].apiKey).toBe('****'); // 短 key 全掩
    expect(body.data.coreService).toBe('active');
    expect(body.data.gatewayConfigPath).toBe(gatewayPath);
  });

  it('API-02: GET 模型列表——文件不存在 → 默认空列表', async () => {
    const res = await app.request('/llm/models');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.config.models).toEqual([]);
    expect(body.data.config.failoverThreshold).toBe(3);
  });

  it('API-03: GET 模型列表——非法条目（缺 model）被过滤', async () => {
    const dir = join(TMP, '.memory-tencentdb');
    mkdirSyncSafe(dir);
    writeFileSync(
      join(dir, 'llm-models.json'),
      JSON.stringify({ models: [{ model: 'ok' }, { baseUrl: 'http://x' }, null, { model: '' }] }),
      'utf8',
    );
    const res = await app.request('/llm/models');
    const body = await res.json();
    expect(body.data.config.models).toHaveLength(1);
    expect(body.data.config.models[0].model).toBe('ok');
  });

  it('API-04: POST 保存——合法输入 → 写 json + 渲染 yaml + 返回成功', async () => {
    const body = {
      failoverThreshold: 3,
      models: [{ model: 'A', baseUrl: 'http://a.test/v1', apiKey: 'k1', maxTokens: 2048, timeoutMs: 15000 }],
    };
    const res = await app.request('/llm/models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.code).toBe(0);
    expect(out.data.models).toEqual(['A']);
    // json 已写入
    const json = JSON.parse(readFileSync(join(TMP, '.memory-tencentdb', 'llm-models.json'), 'utf8'));
    expect(json.models[0].model).toBe('A');
    // yaml 已渲染（llm.models 段含模型项）
    const yaml = readFileSync(gatewayPath, 'utf8');
    expect(yaml).toContain('- model: "A"');
    expect(yaml).toContain('baseUrl: "http://a.test/v1"');
    expect(yaml).toContain('maxTokens: 2048');
  });

  it('API-05: POST 保存——空模型列表 → 400', async () => {
    const res = await app.request('/llm/models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ models: [] }),
    });
    expect(res.status).toBe(400);
    const out = await res.json();
    expect(out.code).not.toBe(0);
  });

  it('API-06: POST 保存——模型缺 model 字段 → 400', async () => {
    const res = await app.request('/llm/models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ models: [{ baseUrl: 'http://x' }] }),
    });
    expect(res.status).toBe(400);
  });

  it('API-07: POST 保存——tdai-gateway.yaml 不存在 → 404', async () => {
    const app2 = await buildApp(join(TMP, 'nonexistent', 'tdai-gateway.yaml'));
    const res = await app2.request('/llm/models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ models: [{ model: 'A' }] }),
    });
    expect(res.status).toBe(404);
    const out = await res.json();
    expect(out.message).toContain('tdai-gateway.yaml 不存在');
  });
});

describe('/llm/models/probe 路由', () => {
  const PROBE_MODEL = 'group/free-limit-xunfei';

  it('API-08: POST 探测——model 为空 → 400', async () => {
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: '' }),
    });
    expect(res.status).toBe(400);
    const out = await res.json();
    expect(out.message).toContain('model 不能为空');
  });

  it('API-09: 探测成功——目录命中 + chat 成功 → available/inCatalog/capability', async () => {
    const { fetchMock, seen } = makeProbeFetch({
      catalogModels: [
        {
          id: PROBE_MODEL,
          display_name: '测试模型',
          context_length: 128000,
          max_output_tokens: 4096,
          reasoning: true,
          tool_call: false,
        },
      ],
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL, baseUrl: 'http://probe09.test/v1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.available).toBe(true);
    expect(body.data.inCatalog).toBe(true);
    expect(body.data.capability).toMatchObject({
      displayName: '测试模型',
      contextLength: 128000,
      maxOutputTokens: 4096,
      reasoning: true,
      toolCall: false,
    });
    expect(body.data.error).toBeUndefined();
    // 两个探测请求都发出
    expect(seen.map((s) => s.url)).toContain('http://probe09.test/v1/models');
    expect(seen.map((s) => s.url)).toContain('http://probe09.test/v1/chat/completions');
  });

  it('API-10: 探测目录未命中——/models 无该模型 → inCatalog:false, capability:null（chat 可用仍为 true）', async () => {
    const { fetchMock } = makeProbeFetch({ catalogModels: [{ id: 'other-model' }] });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL, baseUrl: 'http://probe10.test/v1' }),
    });
    const body = await res.json();
    // 可用性由真实 chat 调用判定，与目录是否命中无关；目录未命中 → inCatalog/capability 为空
    expect(body.data.available).toBe(true);
    expect(body.data.inCatalog).toBe(false);
    expect(body.data.capability).toBeNull();
  });

  it('API-11: 探测 401——目录 401 → error 含 HTTP 401', async () => {
    const { fetchMock } = makeProbeFetch({ catalogStatus: 401, chatStatus: 401 });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL, baseUrl: 'http://probe11.test/v1' }),
    });
    const body = await res.json();
    expect(body.data.available).toBe(false);
    expect(body.data.error).toContain('GET /models → HTTP 401');
    expect(body.data.error).toContain('POST /chat/completions → HTTP 401');
  });

  it('API-12: 探测网络失败——fetch 抛错 → error 含 失败 字样', async () => {
    const { fetchMock } = makeProbeFetch({ throwOn: 'all' });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL, baseUrl: 'http://probe12.test/v1' }),
    });
    const body = await res.json();
    expect(body.data.available).toBe(false);
    expect(body.data.error).toContain('GET /models 失败');
    expect(body.data.error).toContain('POST /chat/completions 失败');
  });

  it('API-13: apiKey ${VAR} 环境变量替换——yaml 顶层 ${TEST_PROBE_KEY} → 请求带替换值', async () => {
    vi.stubEnv('TEST_PROBE_KEY', 'resolved-secret-key');
    const { fetchMock, seen } = makeProbeFetch({ catalogModels: [{ id: PROBE_MODEL }] });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL, baseUrl: 'http://probe13.test/v1' }),
    });
    const body = await res.json();
    expect(body.data.available).toBe(true);
    // 请求必须带替换后的 key，而不是字面量 ${TEST_PROBE_KEY}
    expect(seen[0].headers['authorization']).toBe('Bearer resolved-secret-key');
    expect(seen[0].headers['authorization']).not.toContain('${');
  });

  it('API-14: apiKey 回退——请求不带 key → 回退顶层 llm.apiKey', async () => {
    // 顶层 apiKey 改为明文
    gatewayPath = writeGatewayYaml('http://127.0.0.1:3425/v1', 'toplevel-plain-key');
    const { fetchMock, seen } = makeProbeFetch({ catalogModels: [{ id: PROBE_MODEL }] });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL, baseUrl: 'http://probe14.test/v1' }),
    });
    const body = await res.json();
    expect(body.data.available).toBe(true);
    expect(seen[0].headers['authorization']).toBe('Bearer toplevel-plain-key');
    // 还原顶层配置
    gatewayPath = writeGatewayYaml('http://127.0.0.1:3425/v1', '${TEST_PROBE_KEY}');
  });

  it('API-15: baseUrl 回退——请求不带 baseUrl → 用顶层 llm.baseUrl', async () => {
    const { fetchMock, seen } = makeProbeFetch({ catalogModels: [{ id: PROBE_MODEL }] });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL }), // 无 baseUrl
    });
    const body = await res.json();
    expect(body.data.available).toBe(true);
    expect(seen[0].url).toContain('http://127.0.0.1:3425/v1/models');
  });

  it('API-16: 未配置 baseUrl——行内与顶层均缺失 → 明确错误', async () => {
    const yamlNoBase = writeGatewayYaml(undefined, undefined);
    const app3 = await buildApp(yamlNoBase);
    const { fetchMock } = makeProbeFetch({ catalogModels: [] });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app3.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL }),
    });
    const body = await res.json();
    expect(body.data.available).toBe(false);
    expect(body.data.error).toContain('未配置 baseUrl');
  });

  it('API-17: 请求体 apiKey 含掩码 **** → 视为未提供，回退顶层', async () => {
    // 顶层 apiKey 为明文
    gatewayPath = writeGatewayYaml('http://127.0.0.1:3425/v1', 'toplevel-plain-key');
    const { fetchMock, seen } = makeProbeFetch({ catalogModels: [{ id: PROBE_MODEL }] });
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request('/llm/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL, baseUrl: 'http://probe17.test/v1', apiKey: 'abcd****klmn' }),
    });
    const body = await res.json();
    expect(body.data.available).toBe(true);
    // 掩码 key 被忽略 → 回退顶层明文 key
    expect(seen[0].headers['authorization']).toBe('Bearer toplevel-plain-key');
    // 还原
    gatewayPath = writeGatewayYaml('http://127.0.0.1:3425/v1', '${TEST_PROBE_KEY}');
  });
});

/** mkdir -p。 */
function mkdirSyncSafe(dir: string) {
  mkdirSync(dir, { recursive: true });
}
