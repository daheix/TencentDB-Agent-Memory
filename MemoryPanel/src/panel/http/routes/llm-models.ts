/**
 * /api/v1/llm/models —— TDB LLM 多模型备份列表配置。
 *
 * 职责（面板配置管理业务，用户保存配置时按需触发，非启动时执行）：
 *   - GET：读取 ~/.memory-tencentdb/llm-models.json（单一事实源），返回模型列表
 *     （apiKey 掩码）+ core 服务运行状态。
 *   - POST：校验模型列表 → 写 llm-models.json → 渲染 tdai-gateway.yaml 的
 *     llm.models 段 → systemctl 重启 core → 复验服务状态。
 *
 * 配置路径：tdai-gateway.yaml 路径从 PanelConfig.llmConfigPath 读取
 * （环境变量 TDAI_GATEWAY_CONFIG 注入，即 core 实际读取的配置文件）。
 *
 * 认证豁免：本路由为面板本地运维配置（读写 llm-models.json + systemctl
 * 重启 core），不调用 core 数据面、不涉及用户数据，且面板仅监听
 * 127.0.0.1，故不挂 validatePanelMetaHeaders（该中间件要求 user_key，
 * 而 dsh 嵌入场景无面板登录态，会导致 400 MISSING_USER_KEY）。
 */

import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { Context, Hono } from 'hono';
import type { PanelDeps } from '../../panel-deps.js';
import { respondEnvelope, respondControlError, controlEnvelope } from '../envelope.js';

/** llm-models.json 单一事实源路径。 */
const LLM_MODELS_JSON = join(homedir(), '.memory-tencentdb', 'llm-models.json');

/** core 服务单元名（面板与 core 同机部署，user 级 systemd）。 */
const CORE_SERVICE = 'tdai-memory-core.service';

interface LlmModelItem {
  model: string;
  baseUrl?: string;
  apiKey?: string;
  maxTokens?: number;
  timeoutMs?: number;
}

interface LlmModelsFile {
  failoverThreshold: number;
  models: LlmModelItem[];
}

/** apiKey 掩码：保留前 4 后 4，中间以 * 替代；短 key 全掩。 */
function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}

/** 读取 llm-models.json；不存在或解析失败返回默认空列表。 */
function readModelsFile(): LlmModelsFile {
  try {
    if (!existsSync(LLM_MODELS_JSON)) {
      return { failoverThreshold: 3, models: [] };
    }
    const raw = JSON.parse(readFileSync(LLM_MODELS_JSON, 'utf8')) as Partial<LlmModelsFile>;
    return {
      failoverThreshold: typeof raw.failoverThreshold === 'number' ? raw.failoverThreshold : 3,
      models: Array.isArray(raw.models) ? raw.models.filter((m) => m && typeof m.model === 'string' && m.model.trim()) : [],
    };
  } catch {
    return { failoverThreshold: 3, models: [] };
  }
}

/** 写 llm-models.json（先写临时文件再 rename，防半写）。 */
function writeModelsFile(data: LlmModelsFile): void {
  const dir = dirname(LLM_MODELS_JSON);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${LLM_MODELS_JSON}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  writeFileSync(LLM_MODELS_JSON, readFileSync(tmp, 'utf8'), 'utf8');
}

/** core 服务运行状态（active/inactive/unknown）。 */
function coreServiceStatus(): string {
  try {
    const out = execSync(`systemctl --user is-active ${CORE_SERVICE}`, {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return out || 'unknown';
  } catch {
    return 'unknown';
  }
}

/** 渲染单个模型项为 yaml 列表项文本。 */
function renderModelYaml(m: LlmModelItem, indent: string): string {
  const lines: string[] = [`${indent}- model: "${m.model}"`];
  if (m.baseUrl) lines.push(`${indent}  baseUrl: "${m.baseUrl}"`);
  if (m.apiKey) lines.push(`${indent}  apiKey: "${m.apiKey}"`);
  if (typeof m.maxTokens === 'number') lines.push(`${indent}  maxTokens: ${m.maxTokens}`);
  if (typeof m.timeoutMs === 'number') lines.push(`${indent}  timeoutMs: ${m.timeoutMs}`);
  return lines.join('\n');
}

/**
 * 渲染 llm.models 段进 tdai-gateway.yaml。
 * 策略：定位 `llm:` 段（从该行到下一个顶级 key 前），移除段内已有的
 * models:/failoverThreshold: 块，在段尾追加新的 models 块。
 */
function renderGatewayYaml(yamlPath: string, data: LlmModelsFile): void {
  const yaml = readFileSync(yamlPath, 'utf8');
  // 定位 llm: 段
  const llmMatch = yaml.match(/^llm:\n/m);
  if (!llmMatch) {
    throw new Error('tdai-gateway.yaml 中未找到 llm: 段');
  }
  const llmStart = llmMatch.index ?? 0;
  // 找下一个顶级 key（行首非空格非注释的 key:）
  const rest = yaml.slice(llmStart);
  const nextKeyMatch = rest.slice(6).match(/^\S/m);
  const llmEnd = nextKeyMatch
    ? llmStart + 6 + nextKeyMatch.index!
    : yaml.length;
  const llmBlock = yaml.slice(llmStart, llmEnd);
  // 移除段内已有的 models:/failoverThreshold: 块（含其下缩进内容）
  // 注意：models 列表项与 models: 键同缩进（"- model:" 前仅 2 空格），
  // 旧正则只删键行会残留孤立列表项，破坏 YAML 结构导致 core 读不到 llm 段，
  // 故用一个正则同时匹配键行与后续所有 "- " 列表项行。
  const cleaned = llmBlock
    .replace(/^  models:[ \t]*\n(?:[ \t]*-[ \t].*\n)*/m, '')
    .replace(/^  models:.*$/m, '')
    .replace(/^  failoverThreshold:.*$/m, '')
    .replace(/\n{3,}/g, '\n\n');
  // 组装新的 llm 段
  const modelsYaml = data.models.map((m) => renderModelYaml(m, '  ')).join('\n');
  const newBlock = `${cleaned.replace(/\s+$/, '')}\n  failoverThreshold: ${data.failoverThreshold}\n  models:\n${modelsYaml}\n`;
  const result = yaml.slice(0, llmStart) + newBlock + yaml.slice(llmEnd);
  writeFileSync(yamlPath, result, 'utf8');
}

/** 校验请求体中的模型列表。 */
function validateModels(body: Record<string, unknown>): { ok: true; data: LlmModelsFile } | { ok: false; message: string } {
  const models = body.models;
  if (!Array.isArray(models) || models.length === 0) {
    return { ok: false, message: '模型列表不能为空' };
  }
  const cleaned: LlmModelItem[] = [];
  for (const m of models) {
    if (!m || typeof m !== 'object') return { ok: false, message: '模型项格式错误' };
    const mm = m as Record<string, unknown>;
    const model = typeof mm.model === 'string' ? mm.model.trim() : '';
    if (!model) return { ok: false, message: '每个模型项必须含非空 model' };
    const item: LlmModelItem = { model };
    if (typeof mm.baseUrl === 'string' && mm.baseUrl.trim()) item.baseUrl = mm.baseUrl.trim();
    if (typeof mm.apiKey === 'string' && mm.apiKey.trim()) item.apiKey = mm.apiKey.trim();
    if (typeof mm.maxTokens === 'number') item.maxTokens = mm.maxTokens;
    if (typeof mm.timeoutMs === 'number') item.timeoutMs = mm.timeoutMs;
    cleaned.push(item);
  }
  const threshold = typeof body.failoverThreshold === 'number' && body.failoverThreshold > 0 ? body.failoverThreshold : 3;
  return { ok: true, data: { failoverThreshold: threshold, models: cleaned } };
}

export function registerLlmModelsRoutes(api: Hono, deps: PanelDeps): void {
  /** GET /llm/models —— 读取当前配置 + core 状态。 */
  api.get('/llm/models', async (c: Context) => {
    const cfg = readModelsFile();
    const masked = {
      failoverThreshold: cfg.failoverThreshold,
      models: cfg.models.map((m) => ({
        model: m.model,
        baseUrl: m.baseUrl ?? null,
        apiKey: maskKey(m.apiKey ?? ''),
        maxTokens: m.maxTokens ?? null,
        timeoutMs: m.timeoutMs ?? null,
      })),
    };
    return respondEnvelope(c, {
      code: 0,
      message: 'ok',
      request_id: c.get('reqId') ?? '',
      data: {
        config: masked,
        coreService: coreServiceStatus(),
        gatewayConfigPath: deps.config.llmConfigPath,
      },
    });
  });

  /** POST /llm/models —— 保存配置 → 渲染 yaml → 重启 core → 复验。 */
  api.post('/llm/models', async (c: Context) => {
    const body = await c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}));
    const v = validateModels(body);
    if (!v.ok) {
      return respondControlError(c, 400, v.message);
    }
    const gatewayPath = deps.config.llmConfigPath;
    if (!existsSync(gatewayPath)) {
      return respondControlError(c, 404, `tdai-gateway.yaml 不存在: ${gatewayPath}`);
    }
    try {
      // 1. 写 llm-models.json（单一事实源）
      writeModelsFile(v.data);
      // 2. 渲染 tdai-gateway.yaml
      renderGatewayYaml(gatewayPath, v.data);
      // 3. 重启 core 生效（重启超时不视为配置失败：配置已写入 yaml，
      // 复验服务状态如实返回；core 有在途任务时 stop 阶段可能超过 30s）
      let restartOut = '';
      try {
        restartOut = execSync(`systemctl --user restart ${CORE_SERVICE}`, {
          encoding: 'utf8',
          timeout: 60_000,
          stdio: ['pipe', 'pipe', 'pipe'],
        }).trim();
      } catch (restartErr) {
        const rmsg = restartErr instanceof Error ? restartErr.message : String(restartErr);
        deps.logger.warn(`[llm-models] core 重启命令超时/失败（配置已写入，继续复验状态）: ${rmsg}`);
      }
      // 4. 复验服务状态
      const status = coreServiceStatus();
      if (status !== 'active') {
        return respondEnvelope(c, {
          code: 500,
          message: `配置已写入但 core 重启后状态=${status}（重启可能仍在进行，请稍后检查）`,
          request_id: c.get('reqId') ?? '',
          data: { status, restartOutput: restartOut },
        });
      }
      return respondEnvelope(c, {
        code: 0,
        message: '配置已保存，core 已重启生效',
        request_id: c.get('reqId') ?? '',
        data: { status, models: v.data.models.map((m) => m.model), failoverThreshold: v.data.failoverThreshold },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.logger.error(`[llm-models] 保存配置失败: ${msg}`);
      return respondControlError(c, 500, `配置保存失败: ${msg}`);
    }
  });
}
