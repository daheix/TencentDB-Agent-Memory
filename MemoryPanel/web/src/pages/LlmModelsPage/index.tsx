/**
 * LlmModelsPage — TDB LLM 多模型备份列表配置（数据分析分组）。
 *
 * 功能：
 *   - 加载当前模型列表（GET /api/v1/llm/models，apiKey 为掩码）
 *   - 编辑模型列表：顺序即优先级，第一项为主模型；可增删、上移下移
 *   - 编辑连续失败切换阈值 failoverThreshold
 *   - 保存（POST）→ 面板后端写 llm-models.json + 渲染 tdai-gateway.yaml + 重启 core
 *
 * 语义约定：
 *   - apiKey 在表单中显示为掩码（****）；留空或保持掩码提交时后端不写该项，
 *     该模型继承顶层 llm 默认配置（缺省继承语义）。
 */

import { LlmModelsPanel } from './components/LlmModelsPanel';

export function LlmModelsPage() {
  return <LlmModelsPanel />;
}
