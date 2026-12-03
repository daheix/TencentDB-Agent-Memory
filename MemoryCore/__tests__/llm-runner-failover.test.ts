/**
 * llm-runner-failover.test.ts — StandaloneLLMRunner 多模型 failover 单元测试
 *
 * 覆盖用例（FO-01 ~ FO-07）：
 *   FO-01 连续 N 次失败 → 循环切换下一个模型
 *   FO-02 末尾模型失败 → 循环回开头
 *   FO-03 成功后连续失败计数清零
 *   FO-04 所有模型均失败 → 防死循环放弃重试
 *   FO-05 模块级共享状态跨 runner 实例延续
 *   FO-06 单模型列表不触发切换
 *   FO-07 首次成功不切换
 *
 * 策略：mock 全局 fetch（AI SDK 底层 HTTP），按 baseUrl 区分模型成败；
 *       400 响应使 AI SDK 抛 APICallError 且不重试，run() catch 捕获后触发 failover。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// report 依赖运行时状态，测试中替换为 no-op
vi.mock('../src/core/report/reporter.js', () => ({ report: vi.fn() }));

import { StandaloneLLMRunner } from '../src/adapters/standalone/llm-runner.js';

/** 构造 fetch mock：failBases 中的 baseUrl 返回 400（失败），其余返回成功 chat completion。 */
function makeFetch(failBases: string[]) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (failBases.some((b) => url.includes(b))) {
      return new Response('model unavailable', { status: 400 });
    }
    return new Response(
      JSON.stringify({
        choices: [
          { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
}

function makeLogger() {
  const logs: string[] = [];
  return {
    logs,
    logger: {
      debug: (m: string) => logs.push(`[debug] ${m}`),
      info: (m: string) => logs.push(`[info] ${m}`),
      warn: (m: string) => logs.push(`[warn] ${m}`),
      error: (m: string) => logs.push(`[error] ${m}`),
    },
  };
}

const baseRunParams = { taskId: 't', prompt: 'ping' };

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('StandaloneLLMRunner failover', () => {
  it('FO-01: 连续 3 次失败 → 循环切换下一个模型，新模型重试成功', async () => {
    const { logs, logger } = makeLogger();
    const cfg = {
      baseUrl: 'http://fo01.test/v1',
      apiKey: 'k',
      models: [
        { model: 'A', baseUrl: 'http://fo01-a.test/v1' },
        { model: 'B', baseUrl: 'http://fo01-b.test/v1' },
      ],
      failoverThreshold: 3,
    };
    vi.stubGlobal('fetch', makeFetch(['fo01-a.test']));
    const runner = new StandaloneLLMRunner({ config: cfg, logger: logger as any });

    // 前 2 次调用：A 失败，计数 1、2，未达阈值，throw
    await expect(runner.run(baseRunParams)).rejects.toThrow();
    await expect(runner.run(baseRunParams)).rejects.toThrow();
    // 第 3 次：A 失败计数达 3 → 切换 B → B 成功
    const text = await runner.run(baseRunParams);
    expect(text).toBe('ok');
    expect(logs.some((l) => l.includes('model failover') && l.includes('A -> B'))).toBe(true);
  });

  it('FO-02: 末尾模型连续失败 → 循环切回开头模型', async () => {
    const { logs, logger } = makeLogger();
    const cfg = {
      baseUrl: 'http://fo02.test/v1',
      apiKey: 'k',
      models: [
        { model: 'A', baseUrl: 'http://fo02-a.test/v1' },
        { model: 'B', baseUrl: 'http://fo02-b.test/v1' },
      ],
      failoverThreshold: 1,
    };
    // A、B 都失败，但 A 失败达阈值先切 B，B 失败达阈值切回 A（循环）
    vi.stubGlobal('fetch', makeFetch(['fo02-a.test', 'fo02-b.test']));
    const runner = new StandaloneLLMRunner({ config: cfg, logger: logger as any });

    // 所有模型都失败 → 防死循环放弃（见 FO-04）；此处验证循环切换链发生
    await expect(runner.run(baseRunParams)).rejects.toThrow();
    // 日志应出现至少一次切换（A->B 或 B->A）
    const switchLogs = logs.filter((l) => l.includes('model failover'));
    expect(switchLogs.length).toBeGreaterThanOrEqual(1);
  });

  it('FO-03: 成功后连续失败计数清零，重新累计', async () => {
    const { logger } = makeLogger();
    const cfg = {
      baseUrl: 'http://fo03.test/v1',
      apiKey: 'k',
      models: [
        { model: 'A', baseUrl: 'http://fo03-a.test/v1' },
        { model: 'B', baseUrl: 'http://fo03-b.test/v1' },
      ],
      failoverThreshold: 3,
    };
    // 动态 fetch：A 前 2 次失败，第 3 次成功，之后 A 又失败 2 次
    let aCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('fo03-a.test')) {
        aCalls += 1;
        if (aCalls === 3) {
          return new Response(
            JSON.stringify({
              choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('fail', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const runner = new StandaloneLLMRunner({ config: cfg, logger: logger as any });

    // 失败 2 次
    await expect(runner.run(baseRunParams)).rejects.toThrow();
    await expect(runner.run(baseRunParams)).rejects.toThrow();
    // 第 3 次 A 成功 → 计数清零
    const ok = await runner.run(baseRunParams);
    expect(ok).toBe('ok');
    // 清零后再失败 2 次，不应切换（计数从 0 重新累计，未达 3）
    await expect(runner.run(baseRunParams)).rejects.toThrow();
    await expect(runner.run(baseRunParams)).rejects.toThrow();
    // 第 3 次失败 → 达阈值切换（证明清零生效：否则第 4 次就该切换）
    // 切换后 B 成功
    const ok2 = await runner.run(baseRunParams);
    expect(ok2).toBe('ok');
  });

  it('FO-04: 所有模型均连续失败 → 防死循环放弃重试', async () => {
    const { logs, logger } = makeLogger();
    const cfg = {
      baseUrl: 'http://fo04.test/v1',
      apiKey: 'k',
      models: [
        { model: 'A', baseUrl: 'http://fo04-a.test/v1' },
        { model: 'B', baseUrl: 'http://fo04-b.test/v1' },
      ],
      failoverThreshold: 1,
    };
    vi.stubGlobal('fetch', makeFetch(['fo04-a.test', 'fo04-b.test']));
    const runner = new StandaloneLLMRunner({ config: cfg, logger: logger as any });

    await expect(runner.run(baseRunParams)).rejects.toThrow();
    expect(logs.some((l) => l.includes('所有模型均连续失败，放弃重试'))).toBe(true);
  });

  it('FO-05: 模块级共享状态跨 runner 实例延续', async () => {
    const { logger } = makeLogger();
    const cfg = {
      baseUrl: 'http://fo05.test/v1',
      apiKey: 'k',
      models: [
        { model: 'A', baseUrl: 'http://fo05-a.test/v1' },
        { model: 'B', baseUrl: 'http://fo05-b.test/v1' },
      ],
      failoverThreshold: 1,
    };
    vi.stubGlobal('fetch', makeFetch(['fo05-a.test'])); // A 失败，B 成功
    // runner1：A 失败 1 次（threshold=1）→ 切换 B → B 成功。activeIndex 变为 1
    const r1 = new StandaloneLLMRunner({ config: cfg, logger: logger as any });
    const text1 = await r1.run(baseRunParams);
    expect(text1).toBe('ok'); // B 成功
    // runner2（同配置签名）：应延续 activeIndex=1，直接用 B，不再从 A 开始
    // 记录 r2 开始时的 fetch 调用数，时序切分后 r2 的调用应打到 B（fo05-b.test），而非 A
    const r2 = new StandaloneLLMRunner({ config: cfg, logger: logger as any });
    const fetchMock = vi.mocked(globalThis.fetch as any);
    const callsAtR2Start = fetchMock.mock.calls.length;
    const text2 = await r2.run(baseRunParams);
    expect(text2).toBe('ok');
    const r2Calls = fetchMock.mock.calls.slice(callsAtR2Start);
    const r2HasA = r2Calls.some((c: any[]) => {
      const url = typeof c[0] === 'string' ? c[0] : c[0].toString();
      return url.includes('fo05-a.test');
    });
    expect(r2HasA).toBe(false);
  });

  it('FO-06: 单模型列表不触发切换', async () => {
    const { logs, logger } = makeLogger();
    const cfg = {
      baseUrl: 'http://fo06.test/v1',
      apiKey: 'k',
      model: 'A', // 无 models 列表 → 单模型
      failoverThreshold: 3,
    };
    vi.stubGlobal('fetch', makeFetch(['fo06.test']));
    const runner = new StandaloneLLMRunner({ config: cfg, logger: logger as any });

    for (let i = 0; i < 5; i++) {
      await expect(runner.run(baseRunParams)).rejects.toThrow();
    }
    // 单模型不应有任何切换日志
    expect(logs.some((l) => l.includes('model failover'))).toBe(false);
  });

  it('FO-07: 首次调用成功不切换', async () => {
    const { logs, logger } = makeLogger();
    const cfg = {
      baseUrl: 'http://fo07.test/v1',
      apiKey: 'k',
      models: [
        { model: 'A', baseUrl: 'http://fo07-a.test/v1' },
        { model: 'B', baseUrl: 'http://fo07-b.test/v1' },
      ],
      failoverThreshold: 3,
    };
    vi.stubGlobal('fetch', makeFetch([])); // 全成功
    const runner = new StandaloneLLMRunner({ config: cfg, logger: logger as any });
    const text = await runner.run(baseRunParams);
    expect(text).toBe('ok');
    expect(logs.some((l) => l.includes('model failover'))).toBe(false);
  });
});
