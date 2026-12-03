/**
 * llm-models-api.test.ts — LLM 多模型配置 API 客户端全量测试
 *
 * 覆盖用例（FE-API-01 ~ FE-API-06）：
 *   FE-API-01 getLlmModels：GET /api/v1/llm/models + 信封解包
 *   FE-API-02 saveLlmModels：POST 路径 + body 透传 + 解包
 *   FE-API-03 probeLlmModel：POST /probe 路径 + 必填/可选字段构造
 *   FE-API-04 probeLlmModel：可选字段缺省时 body 只含 model
 *   FE-API-05 信封 code≠0 → 抛 ApiError（rawMessage 为服务端 message）
 *   FE-API-06 HTTP 401 → 抛 ApiError 且发出 auth:unauthorized 事件
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  getLlmModels,
  saveLlmModels,
  probeLlmModel,
  type LlmModelProbeResult,
} from '../src/lib/api/llm-models';
import { ApiError } from '../src/lib/api/base';

/** 构造信封响应 fetch mock，记录请求细节。 */
function makeFetch(envelope: unknown, status = 200) {
  const seen: Array<{ method: string; url: string; body?: string }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      method: init?.method ?? 'GET',
      url: typeof input === 'string' ? input : input.toString(),
      body: init?.body as string | undefined,
    });
    return new Response(JSON.stringify(envelope), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, seen };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const GET_ENV = {
  code: 0,
  message: 'ok',
  request_id: 'r1',
  data: {
    config: {
      failoverThreshold: 3,
      models: [{ model: 'A', baseUrl: 'http://a.test/v1', apiKey: 'abcd****klmn', maxTokens: 2048, timeoutMs: 15000 }],
    },
    coreService: 'active',
    gatewayConfigPath: '/x/tdai-gateway.yaml',
  },
};

describe('LLM 多模型 API 客户端', () => {
  it('FE-API-01: getLlmModels → GET /api/v1/llm/models + 解包', async () => {
    const { seen } = makeFetch(GET_ENV);
    const data = await getLlmModels();
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/api/v1/llm/models' });
    expect(data.config.models[0].model).toBe('A');
    expect(data.coreService).toBe('active');
    expect(data.gatewayConfigPath).toBe('/x/tdai-gateway.yaml');
  });

  it('FE-API-02: saveLlmModels → POST /api/v1/llm/models + body 透传', async () => {
    const saveEnv = { code: 0, message: '已保存', request_id: 'r2', data: { status: 'active', models: ['A'], failoverThreshold: 3 } };
    const { seen } = makeFetch(saveEnv);
    const body = { failoverThreshold: 3, models: [{ model: 'A', baseUrl: 'http://a.test/v1' }] };
    const data = await saveLlmModels(body);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/v1/llm/models' });
    expect(JSON.parse(seen[0].body!)).toEqual(body);
    expect(data.models).toEqual(['A']);
    expect(data.status).toBe('active');
  });

  it('FE-API-03: probeLlmModel → POST /probe 路径 + 必填/可选字段构造', async () => {
    const probeEnv = {
      code: 0,
      message: 'ok',
      request_id: 'r3',
      data: { available: true, inCatalog: true, capability: { displayName: 'M', contextLength: 8192, maxOutputTokens: 4096, reasoning: false, toolCall: true } } as LlmModelProbeResult,
    };
    const { seen } = makeFetch(probeEnv);
    const data = await probeLlmModel({ model: 'A', baseUrl: 'http://a.test/v1', apiKey: 'plain-key' });
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/v1/llm/models/probe' });
    expect(JSON.parse(seen[0].body!)).toEqual({ model: 'A', baseUrl: 'http://a.test/v1', apiKey: 'plain-key' });
    expect(data.available).toBe(true);
    expect(data.capability?.contextLength).toBe(8192);
  });

  it('FE-API-04: probeLlmModel 可选字段缺省 → body 只含 model', async () => {
    const probeEnv = { code: 0, message: 'ok', request_id: 'r4', data: { available: false, inCatalog: false, capability: null, error: 'HTTP 401' } as LlmModelProbeResult };
    const { seen } = makeFetch(probeEnv);
    await probeLlmModel({ model: 'B' });
    expect(JSON.parse(seen[0].body!)).toEqual({ model: 'B' });
  });

  it('FE-API-05: 信封 code≠0 → 抛 ApiError（rawMessage 为服务端 message）', async () => {
    makeFetch({ code: 400, message: '模型列表校验失败', request_id: 'r5', data: null }, 200);
    await expect(getLlmModels()).rejects.toMatchObject({ name: 'ApiError', code: 400, rawMessage: '模型列表校验失败' });
  });

  it('FE-API-06: HTTP 401 → 抛 ApiError 且发出 auth:unauthorized 事件', async () => {
    makeFetch({ code: 401, message: 'unauthorized', data: null }, 401);
    const handler = vi.fn();
    window.addEventListener('auth:unauthorized', handler);
    await expect(getLlmModels()).rejects.toMatchObject({ name: 'ApiError', status: 401 });
    expect(handler).toHaveBeenCalledTimes(1);
    window.removeEventListener('auth:unauthorized', handler);
  });
});
