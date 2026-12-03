/**
 * llm-models-i18n.test.ts — LLM 多模型配置页 i18n 资源全量测试
 *
 * 覆盖用例（FE-I18N-01 ~ FE-I18N-04）：
 *   FE-I18N-01 zh-CN 资源：llmModels.* 无单花括号占位符残留（插值失效回归）
 *   FE-I18N-02 en-US 资源：同上
 *   FE-I18N-03 探测相关键齐备且占位符为双花括号格式
 *   FE-I18N-04 真实 i18next 实例插值：{{var}} 正确替换（端到端验证修复）
 *
 * 背景：i18next v26 默认插值器只认双花括号 {{name}}，单花括号 {name}
 * 会原样输出且无告警（本轮修复的根因），故以全量扫描防回归。
 */
import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import { zhCN } from '../src/i18n/zh-CN';
import { enUS } from '../src/i18n/en-US';

/** 单花括号占位符（非双花括号），即 i18next 无法插值的格式。
 *  前后均需排除相邻花括号，避免把 {{n}} 内部子串 {n} 误判。 */
const SINGLE_BRACE = /(?<!\{)\{[a-zA-Z_][a-zA-Z0-9_]*\}(?!\})/;

/** llmModels 相关键 */
const LLM_KEYS = Object.keys(zhCN).filter((k) => k.startsWith('llmModels.'));

describe('llmModels i18n 资源', () => {
  it('FE-I18N-01: zh-CN 无单花括号占位符残留', () => {
    const offenders = LLM_KEYS.filter((k) => SINGLE_BRACE.test(zhCN[k]));
    expect(offenders).toEqual([]);
  });

  it('FE-I18N-02: en-US 无单花括号占位符残留', () => {
    const enKeys = Object.keys(enUS).filter((k) => k.startsWith('llmModels.'));
    const offenders = enKeys.filter((k) => SINGLE_BRACE.test(enUS[k]));
    expect(offenders).toEqual([]);
    // 中英键集合一致
    expect(enKeys.sort()).toEqual([...LLM_KEYS].sort());
  });

  it('FE-I18N-03: 探测相关键齐备且占位符为双花括号', () => {
    const probeKeys = [
      'llmModels.probe',
      'llmModels.probing',
      'llmModels.probeAvailable',
      'llmModels.probeUnavailable',
      'llmModels.capability',
      'llmModels.coreStatus',
      'llmModels.saved',
      'llmModels.orderHint',
    ];
    for (const key of probeKeys) {
      expect(zhCN[key], `${key} 应存在`).toBeTruthy();
      expect(enUS[key], `${key} 应存在`).toBeTruthy();
    }
    // 含插值的键必须是双花括号
    for (const key of ['llmModels.probeAvailable', 'llmModels.probeUnavailable', 'llmModels.capability', 'llmModels.coreStatus', 'llmModels.saved', 'llmModels.orderHint']) {
      expect(zhCN[key]).toMatch(/\{\{[a-zA-Z_][a-zA-Z0-9_]*\}\}/);
    }
  });

  it('FE-I18N-04: 真实 i18next 插值生效（端到端验证修复）', async () => {
    await i18next.init({
      lng: 'zh-CN',
      // v26 转义开关在 interpolation.escapeValue（值原样插入，组件侧 React 文本节点自行转义）
      interpolation: { escapeValue: false },
      resources: {
        'zh-CN': { translation: zhCN },
        'en-US': { translation: enUS },
      },
    });
    // 探测结果插值
    expect(i18next.t('llmModels.probeAvailable', { model: 'group/free-limit-xunfei' }))
      .toBe('可用：group/free-limit-xunfei');
    expect(i18next.t('llmModels.probeUnavailable', { error: 'HTTP 401' }))
      .toBe('不可用：HTTP 401');
    expect(i18next.t('llmModels.capability', { ctx: '—', max: '—', reasoning: '✗', tool: '✓' }))
      .toBe('上下文 — · 最大输出 — · 推理 ✗ · 工具 ✓');
    // 核心状态插值
    expect(i18next.t('llmModels.coreStatus', { status: 'active', path: '/x/tdai-gateway.yaml' }))
      .toBe('Core 服务状态：active（配置文件：/x/tdai-gateway.yaml）');
    expect(i18next.t('llmModels.saved', { count: 3, status: 'active' }))
      .toBe('配置已保存（3 个模型），core 状态：active');
    // 英文
    expect(i18next.t('llmModels.probeAvailable', { lng: 'en-US', model: 'm1' }))
      .toContain('m1');
    await i18next.changeLanguage('zh-CN');
  });
});
