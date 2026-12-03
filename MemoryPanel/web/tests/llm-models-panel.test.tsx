/**
 * llm-models-panel.test.tsx — LLM 多模型配置面板组件全量测试
 *
 * 覆盖用例（FE-PANEL-01 ~ FE-PANEL-07）：
 *   FE-PANEL-01 初始渲染：模型行、四参数标签、探测按钮、Core 状态 Alert
 *   FE-PANEL-02 探测成功：探测请求参数构造正确 + 结果展示 + maxTokens 自动填
 *   FE-PANEL-03 maxTokens 自动填封顶 AUTO_MAX_TOKENS_CAP=8192
 *   FE-PANEL-04 用户已填 maxTokens 时探测不覆盖
 *   FE-PANEL-05 探测失败：展示不可用与错误信息
 *   FE-PANEL-06 空模型名点探测：不发请求，展示必填提示
 *   FE-PANEL-07 保存：掩码 apiKey 不提交 + 成功消息展示
 *
 * 环境：jsdom + react-dom/client + act；i18next 真实实例（zh-CN 资源，验证插值）。
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { LlmModelsPanel } from '../src/pages/LlmModelsPage/components/LlmModelsPanel';
import {
  getLlmModels,
  saveLlmModels,
  probeLlmModel,
} from '../src/lib/api/llm-models';

vi.mock('@/lib/api/llm-models', () => ({
  getLlmModels: vi.fn(),
  saveLlmModels: vi.fn(),
  probeLlmModel: vi.fn(),
}));

vi.mock('@/lib/tea-bridge', () => ({
  tea: { notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() } },
}));

import { zhCN } from '../src/i18n/zh-CN';

let i18n: i18next.Types.i18n;

const GET_DATA = {
  config: {
    failoverThreshold: 3,
    models: [
      { model: 'group/primary', baseUrl: 'http://a.test/v1', apiKey: '', maxTokens: null, timeoutMs: null },
      { model: 'group/backup', baseUrl: 'http://b.test/v1', apiKey: 'abcd****efgh', maxTokens: 100, timeoutMs: null },
    ],
  },
  coreService: 'active',
  gatewayConfigPath: '/x/tdai-gateway.yaml',
};

/** 渲染面板并等待首屏加载完成。 */
function renderPanel() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(I18nextProvider, { i18n }, createElement(LlmModelsPanel)),
    );
  });
  return { container, root };
}
/** 等待条件成立（轮询 + act 刷新）。 */
async function waitFor(cond: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  for (;;) {
    if (cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor 超时');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

/** 第 i 行的 DOM 子树（行容器为带 border 的 div，按 input 数量定位）。 */
function rowContainer(container: HTMLElement, rowIndex: number): HTMLElement {
  const rows = container.querySelectorAll('div[style*="border"]');
  return rows[rowIndex];
}

/** 行内输入框（顺序：model, baseUrl, apiKey, maxTokens, timeoutMs） */
function inputsOf(row: HTMLElement): HTMLInputElement[] {
  return Array.from(row.querySelectorAll('input')) as HTMLInputElement[];
}

/** 模拟受控输入（React 18 jsdom 标准手法）。 */
function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** 点击探测按钮（行内文本为「探测」的 button）。 */
function clickProbe(row: HTMLElement) {
  const btn = Array.from(row.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('探测'),
  )!;
  act(() => {
    btn.click();
  });
}

beforeAll(async () => {
  await i18next.init({
    lng: 'zh-CN',
    // v26 转义开关在 interpolation.escapeValue（值原样插入，React 文本节点自行转义）
    interpolation: { escapeValue: false },
    resources: { 'zh-CN': { translation: zhCN } },
  });
  // v26 init 返回值接口不完整，用模块单例（已初始化）作为 provider 实例
  i18n = i18next;
});

beforeEach(() => {
  vi.mocked(getLlmModels).mockResolvedValue(GET_DATA);
  vi.mocked(saveLlmModels).mockResolvedValue({ status: 'active', models: ['group/primary'], failoverThreshold: 3 });
  vi.mocked(probeLlmModel).mockResolvedValue({
    available: true,
    inCatalog: true,
    capability: { displayName: '主模型', contextLength: 128000, maxOutputTokens: 4096, reasoning: false, toolCall: true },
  });
});

describe('LlmModelsPanel 组件', () => {
  it('FE-PANEL-01: 初始渲染——模型行、四参数标签、探测按钮、Core 状态', async () => {
    const { container } = renderPanel();
    await waitFor(() => container.querySelectorAll('input').length >= 10); // 2 行 × 5 输入

    const row0 = rowContainer(container, 0);
    const inputs = inputsOf(row0);
    expect(inputs[0].value).toBe('group/primary'); // model
    // 四参数标签
    expect(row0.textContent).toContain('Base URL');
    expect(row0.textContent).toContain('API Key');
    expect(row0.textContent).toContain('Max Tokens');
    expect(row0.textContent).toContain('超时(ms)');
    // 探测按钮存在且可用（模型名非空 → 不禁用）
    const probeBtn = Array.from(row0.querySelectorAll('button')).find((b) => b.textContent?.includes('探测'))!;
    expect(probeBtn).toBeTruthy();
    // 第一行提示「主模型」，第二行「备用 2」
    expect(rowContainer(container, 0).textContent).toContain('主模型');
    expect(rowContainer(container, 1).textContent).toContain('备用 2');
    // Core 状态 Alert（插值生效）
    expect(container.textContent).toContain('Core 服务状态：active（配置文件：/x/tdai-gateway.yaml）');
  });

  it('FE-PANEL-02: 探测成功——请求参数正确 + 结果展示 + maxTokens 自动填', async () => {
    const { container } = renderPanel();
    await waitFor(() => container.querySelectorAll('input').length >= 10);

    const row0 = rowContainer(container, 0);
    const inputs = inputsOf(row0);
    expect(inputs[3].value).toBe(''); // maxTokens 初始空

    clickProbe(row0);
    await waitFor(() => inputsOf(rowContainer(container, 0))[3].value !== '');

    // 探测请求参数：模型名 + baseUrl；apiKey 空 → 不传
    expect(probeLlmModel).toHaveBeenCalledWith({ model: 'group/primary', baseUrl: 'http://a.test/v1' });
    // 探测结果展示（插值）
    const rowText = rowContainer(container, 0).textContent!;
    expect(rowText).toContain('可用：group/primary');
    expect(rowText).toContain('上下文 128,000');
    expect(rowText).toContain('最大输出 4,096');
    expect(rowText).toContain('推理 ✗');
    expect(rowText).toContain('工具 ✓');
    // maxTokens 自动填（4096 ≤ 8192 封顶）
    expect(inputsOf(rowContainer(container, 0))[3].value).toBe('4096');
  });

  it('FE-PANEL-03: maxTokens 自动填封顶 AUTO_MAX_TOKENS_CAP=8192', async () => {
    vi.mocked(probeLlmModel).mockResolvedValue({
      available: true,
      inCatalog: true,
      capability: { maxOutputTokens: 32768 }, // 超上限
    });
    const { container } = renderPanel();
    await waitFor(() => container.querySelectorAll('input').length >= 10);

    clickProbe(rowContainer(container, 0));
    await waitFor(() => inputsOf(rowContainer(container, 0))[3].value !== '');
    expect(inputsOf(rowContainer(container, 0))[3].value).toBe('8192');
  });

  it('FE-PANEL-04: 用户已填 maxTokens 时探测不覆盖', async () => {
    // 第二行 maxTokens=100（GET_DATA 预设）
    const { container } = renderPanel();
    await waitFor(() => container.querySelectorAll('input').length >= 10);

    clickProbe(rowContainer(container, 1));
    await waitFor(() =>
      rowContainer(container, 1).textContent?.includes('可用：group/backup'),
    );
    // maxTokens 保持用户填的 100
    expect(inputsOf(rowContainer(container, 1))[3].value).toBe('100');
    // 掩码 apiKey 不传（含 **** → undefined）
    expect(probeLlmModel).toHaveBeenCalledWith({ model: 'group/backup', baseUrl: 'http://b.test/v1' });
  });

  it('FE-PANEL-05: 探测失败——展示不可用与错误信息', async () => {
    vi.mocked(probeLlmModel).mockResolvedValue({
      available: false,
      inCatalog: false,
      capability: null,
      error: 'GET /models → HTTP 401',
    });
    const { container } = renderPanel();
    await waitFor(() => container.querySelectorAll('input').length >= 10);

    clickProbe(rowContainer(container, 0));
    await waitFor(() =>
      rowContainer(container, 0).textContent?.includes('不可用'),
    );
    const rowText = rowContainer(container, 0).textContent!;
    expect(rowText).toContain('不可用：GET /models → HTTP 401');
    expect(rowText).toContain('未在目录中找到');
    // 失败不自动填 maxTokens
    expect(inputsOf(rowContainer(container, 0))[3].value).toBe('');
  });

  it('FE-PANEL-06: 空模型名——探测按钮禁用不发请求；保存触发必填提示', async () => {
    const { container } = renderPanel();
    await waitFor(() => container.querySelectorAll('input').length >= 10);

    // 新建一行（模型名为空）
    const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('添加模型'),
    )!;
    act(() => addBtn.click());
    await waitFor(() => container.querySelectorAll('div[style*="border"]').length === 3);

    // 空模型名 → 探测按钮禁用（UI 防护，点击不发请求）
    const row2 = rowContainer(container, 2);
    const probeBtn = Array.from(row2.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('探测'),
    )!;
    expect(probeBtn.disabled).toBe(true);
    act(() => probeBtn.click());
    expect(probeLlmModel).not.toHaveBeenCalled();

    // 保存路径的必填校验（覆盖 llmModels.error.modelRequired 插值）
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存并重启'),
    )!;
    act(() => saveBtn.click());
    await waitFor(() => container.textContent?.includes('每个模型项必须填写模型名'));
    expect(saveLlmModels).not.toHaveBeenCalled();
  });

  it('FE-PANEL-07: 保存——掩码 apiKey 不提交 + 成功消息', async () => {
    const { container } = renderPanel();
    await waitFor(() => container.querySelectorAll('input').length >= 10);

    // 第一行填 apiKey，第二行掩码不动
    const row0 = rowContainer(container, 0);
    setInputValue(inputsOf(row0)[2], 'my-new-key');

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存并重启'),
    )!;
    act(() => saveBtn.click());
    await waitFor(() => container.textContent?.includes('配置已保存'));

    // 保存请求体：第一行带新 key，第二行掩码不提交
    expect(saveLlmModels).toHaveBeenCalledWith({
      failoverThreshold: 3,
      models: [
        { model: 'group/primary', baseUrl: 'http://a.test/v1', apiKey: 'my-new-key' },
        { model: 'group/backup', baseUrl: 'http://b.test/v1', maxTokens: 100 },
      ],
    });
    expect(container.textContent).toContain('配置已保存（1 个模型）');
  });
});
