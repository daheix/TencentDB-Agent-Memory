/**
 * api/llm-models.ts — TDB LLM 多模型备份列表配置 API 客户端。
 *
 * 走面板 /api/v1/llm/models（GET/POST），信封解包复用 base 的 unwrapEnvelope。
 * 配置单一事实源为 ~/.memory-tencentdb/llm-models.json，保存后面板后端
 * 渲染 tdai-gateway.yaml 并重启 core 生效。
 */

import { request, unwrapEnvelope } from './base';
import type { MetaEnvelope } from './types';

export interface LlmModelItem {
  model: string;
  baseUrl?: string;
  apiKey?: string;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LlmModelsGetResult {
  config: {
    failoverThreshold: number;
    models: Array<{
      model: string;
      baseUrl: string | null;
      /** apiKey 掩码（如 ab12****cd34）；无 key 时为空串。 */
      apiKey: string;
      maxTokens: number | null;
      timeoutMs: number | null;
    }>;
  };
  coreService: string;
  gatewayConfigPath: string;
}

export interface LlmModelsSaveResult {
  status: string;
  models: string[];
  failoverThreshold: number;
}

export interface LlmModelCapability {
  displayName?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  reasoning?: boolean;
  toolCall?: boolean;
}

export interface LlmModelProbeResult {
  available: boolean;
  inCatalog: boolean;
  capability: LlmModelCapability | null;
  error?: string;
}

export async function getLlmModels(): Promise<LlmModelsGetResult> {
  const env = await request<MetaEnvelope<LlmModelsGetResult>>('GET', '/api/v1/llm/models');
  return unwrapEnvelope(env, '获取模型列表失败');
}

export async function saveLlmModels(
  body: { failoverThreshold: number; models: LlmModelItem[] },
): Promise<LlmModelsSaveResult> {
  const env = await request<MetaEnvelope<LlmModelsSaveResult>>('POST', '/api/v1/llm/models', body);
  return unwrapEnvelope(env, '保存模型列表失败');
}

/**
 * 探测单模型可用性与能力：后端先查网关 /models 目录（拿能力），
 * 再做一次最小 chat 调用（验真实可用性）。
 * apiKey 传掩码值（含 ****）时后端会忽略，视为留空继承默认。
 */
export async function probeLlmModel(
  body: { model: string; baseUrl?: string; apiKey?: string },
): Promise<LlmModelProbeResult> {
  const env = await request<MetaEnvelope<LlmModelProbeResult>>('POST', '/api/v1/llm/models/probe', body);
  return unwrapEnvelope(env, '模型探测失败');
}
