/**
 * LlmModelsPanel — LLM 多模型备份列表配置主面板。
 *
 * 布局（两段式行，避免单行六列拥挤）：
 *   第一段：模型名输入 + 探测按钮 + 排序/删除操作；
 *   第二段：baseUrl / apiKey / maxTokens / timeoutMs 四个参数（带小标签）。
 *
 * 探测：调用 /api/v1/llm/models/probe —— 后端查网关 /models 目录拿能力
 * （上下文长度/最大输出/推理/工具），再做一次最小 chat 调用验真实可用性。
 * 探测成功后若用户未填 maxTokens，按模型能力自动填写（封顶
 * AUTO_MAX_TOKENS_CAP，避免过大输出拖慢记忆抽取）。
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, Button, Text, Justify, H3, Input, Alert } from 'tea-component';
import { AddIcon, DeleteIcon, ArrowUpIcon, ArrowDownIcon } from 'tea-icons-react';
import {
  getLlmModels,
  saveLlmModels,
  probeLlmModel,
  type LlmModelItem,
  type LlmModelProbeResult,
} from '@/lib/api/llm-models';
import { tea } from '@/lib/tea-bridge';

/** 表单中的模型行（apiKey 编辑态：掩码值或用户输入的新值） */
interface EditRow extends LlmModelItem {}

/** 探测结果按行索引存储 */
type ProbeMap = Record<number, LlmModelProbeResult>;

/** maxTokens 自动填写上限：取模型能力与合理上限的较小值 */
const AUTO_MAX_TOKENS_CAP = 8192;

/** 能力数字展示（千分位） */
function fmtNum(n?: number): string {
  return n == null ? '—' : n.toLocaleString('en-US');
}

/** 布尔能力展示（✓/✗） */
function fmtBool(v?: boolean): string {
  return v == null ? '—' : v ? '✓' : '✗';
}

export function LlmModelsPanel() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<EditRow[]>([]);
  const [thresholdText, setThresholdText] = useState('3');
  const [coreService, setCoreService] = useState('unknown');
  const [gatewayConfigPath, setGatewayConfigPath] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [probes, setProbes] = useState<ProbeMap>({});
  const [probingIdx, setProbingIdx] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getLlmModels();
      setRows(
        data.config.models.map((m) => ({
          model: m.model,
          baseUrl: m.baseUrl ?? '',
          // 掩码值原样带回编辑框；用户可直接改或留空
          apiKey: m.apiKey ?? '',
          maxTokens: m.maxTokens ?? undefined,
          timeoutMs: m.timeoutMs ?? undefined,
        })),
      );
      setThresholdText(String(data.config.failoverThreshold));
      setCoreService(data.coreService);
      setGatewayConfigPath(data.gatewayConfigPath);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // ---- 行操作 ----
  const addRow = () => {
    setRows((rs) => [...rs, { model: '', baseUrl: '', apiKey: '' }]);
  };
  const removeRow = (i: number) => {
    setRows((rs) => rs.filter((_, idx) => idx !== i));
    setProbes((p) => {
      const next = { ...p };
      delete next[i];
      return next;
    });
  };
  const moveRow = (i: number, dir: -1 | 1) => {
    setRows((rs) => {
      const j = i + dir;
      if (j < 0 || j >= rs.length) return rs;
      const next = [...rs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };
  const patchRow = (i: number, patch: Partial<EditRow>) => {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  };

  // ---- 模型探测（查目录能力 + 最小调用验可用性） ----
  const handleProbe = async (i: number) => {
    const r = rows[i];
    const model = r.model.trim();
    if (!model) {
      setError(t('llmModels.error.modelRequired'));
      return;
    }
    setProbingIdx(i);
    setError(null);
    try {
      const res = await probeLlmModel({
        model,
        baseUrl: r.baseUrl && r.baseUrl.trim() ? r.baseUrl.trim() : undefined,
        // 掩码值（含 ****）或空 → 不传，后端按留空继承默认处理
        apiKey: r.apiKey && !r.apiKey.includes('****') ? r.apiKey.trim() : undefined,
      });
      setProbes((p) => ({ ...p, [i]: res }));
      // 探测成功且用户未填 maxTokens → 按模型能力自动填写
      if (res.available && res.capability?.maxOutputTokens != null && r.maxTokens == null) {
        patchRow(i, { maxTokens: Math.min(res.capability.maxOutputTokens, AUTO_MAX_TOKENS_CAP) });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setProbes((p) => ({
        ...p,
        [i]: { available: false, inCatalog: false, capability: null, error: msg },
      }));
    } finally {
      setProbingIdx(null);
    }
  };

  const handleSave = async () => {
    const cleaned: LlmModelItem[] = [];
    for (const r of rows) {
      const model = r.model.trim();
      if (!model) {
        setError(t('llmModels.error.modelRequired'));
        return;
      }
      const item: LlmModelItem = { model };
      if (r.baseUrl && r.baseUrl.trim()) item.baseUrl = r.baseUrl.trim();
      // 掩码值（含 ****）或空 → 不提交 apiKey，该模型继承顶层默认
      if (r.apiKey && !r.apiKey.includes('****')) item.apiKey = r.apiKey.trim();
      if (typeof r.maxTokens === 'number') item.maxTokens = r.maxTokens;
      if (typeof r.timeoutMs === 'number') item.timeoutMs = r.timeoutMs;
      cleaned.push(item);
    }
    const th = Number(thresholdText);
    if (!Number.isFinite(th) || th < 1 || !Number.isInteger(th)) {
      setError(t('llmModels.error.thresholdInvalid'));
      return;
    }
    setSaving(true);
    setError(null);
    setResult(null);
    try {
      const res = await saveLlmModels({ failoverThreshold: th, models: cleaned });
      setResult(t('llmModels.saved', { status: res.status, count: res.models.length }));
      await refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      tea.notify.error(e);
    } finally {
      setSaving(false);
    }
  };

  const coreOk = coreService === 'active';

  return (
    <div style={{ padding: 24, maxWidth: 960 }}>
      <Justify
        left={
          <div>
            <H3>{t('llmModels.title')}</H3>
          </div>
        }
      />

      <Alert type={coreOk ? 'info' : 'warning'} style={{ marginTop: 12 }}>
        {t('llmModels.coreStatus', { status: coreService, path: gatewayConfigPath })}
      </Alert>

      {error && (
        <div style={{ marginTop: 12 }}>
          <Alert type="error">
            {error}
            <Button type="text" style={{ marginLeft: 8 }} onClick={() => setError(null)}>
              {t('llmModels.dismiss')}
            </Button>
          </Alert>
        </div>
      )}
      {result && (
        <div style={{ marginTop: 12 }}>
          <Alert type="success">{result}</Alert>
        </div>
      )}

      <Card style={{ marginTop: 16 }}>
        <Card.Body>
          <Text theme="strong" style={{ display: 'block', marginBottom: 12 }}>
            {t('llmModels.modelsTitle')}
          </Text>
          {loading ? (
            <Text theme="weak">…</Text>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {rows.map((r, i) => {
                const probe = probes[i];
                return (
                  <div
                    key={i}
                    style={{
                      border: '1px solid var(--td-border-color, #e3e6eb)',
                      borderRadius: 8,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    {/* 第一段：模型名 + 探测 + 排序/删除 */}
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Input
                          value={r.model}
                          onChange={(v) => patchRow(i, { model: v })}
                          placeholder={t('llmModels.modelPlaceholder')}
                          style={{ width: '100%' }}
                        />
                        <Text theme="weak" style={{ fontSize: 12 }}>
                          {i === 0 ? t('llmModels.primaryHint') : t('llmModels.orderHint', { n: i + 1 })}
                        </Text>
                      </div>
                      <Button
                        type="primary"
                        loading={probingIdx === i}
                        disabled={!r.model.trim()}
                        onClick={() => void handleProbe(i)}
                      >
                        {probingIdx === i ? t('llmModels.probing') : t('llmModels.probe')}
                      </Button>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <Button
                          type="icon"
                          tooltip={t('llmModels.moveUp')}
                          disabled={i === 0}
                          onClick={() => moveRow(i, -1)}
                        >
                          <ArrowUpIcon size={14} />
                        </Button>
                        <Button
                          type="icon"
                          tooltip={t('llmModels.moveDown')}
                          disabled={i === rows.length - 1}
                          onClick={() => moveRow(i, 1)}
                        >
                          <ArrowDownIcon size={14} />
                        </Button>
                        <Button
                          type="icon"
                          tooltip={t('llmModels.remove')}
                          onClick={() => removeRow(i)}
                        >
                          <DeleteIcon size={14} />
                        </Button>
                      </div>
                    </div>

                    {/* 探测结果展示（允许换行，不设固定宽度） */}
                    {probe && (
                      <Text
                        style={{ fontSize: 12, display: 'block', whiteSpace: 'normal', wordBreak: 'break-word' }}
                        theme={probe.available ? 'weak' : 'danger'}
                      >
                        {probe.available
                          ? t('llmModels.probeAvailable', { model: r.model.trim() })
                          : t('llmModels.probeUnavailable', { error: probe.error ?? '' })}
                        {probe.capability && (
                          <span>
                            {' · '}
                            {t('llmModels.capability', {
                              ctx: fmtNum(probe.capability.contextLength),
                              max: fmtNum(probe.capability.maxOutputTokens),
                              reasoning: fmtBool(probe.capability.reasoning),
                              tool: fmtBool(probe.capability.toolCall),
                            })}
                          </span>
                        )}
                        {!probe.inCatalog && (
                          <span> {t('llmModels.capabilityUnknown')}</span>
                        )}
                      </Text>
                    )}

                    {/* 第二段：四个参数（带小标签） */}
                    <div
                      style={{
                        display: 'grid',
                        // minmax(0,…) 防长值溢出轨道（better-layout 检测项）
                        gridTemplateColumns:
                          'minmax(0, 1.3fr) minmax(0, 1.3fr) minmax(0, 0.8fr) minmax(0, 0.9fr)',
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <Text theme="weak" style={{ fontSize: 12, display: 'block', marginBottom: 2 }}>
                          {t('llmModels.baseUrlLabel')}
                        </Text>
                        <Input
                          value={r.baseUrl ?? ''}
                          onChange={(v) => patchRow(i, { baseUrl: v })}
                          placeholder={t('llmModels.baseUrlPlaceholder')}
                          style={{ width: '100%' }}
                        />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <Text theme="weak" style={{ fontSize: 12, display: 'block', marginBottom: 2 }}>
                          {t('llmModels.apiKeyLabel')}
                        </Text>
                        <Input
                          value={r.apiKey ?? ''}
                          onChange={(v) => patchRow(i, { apiKey: v })}
                          placeholder={t('llmModels.apiKeyPlaceholder')}
                          style={{ width: '100%' }}
                        />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <Text theme="weak" style={{ fontSize: 12, display: 'block', marginBottom: 2 }}>
                          {t('llmModels.maxTokensLabel')}
                        </Text>
                        <Input
                          value={r.maxTokens != null ? String(r.maxTokens) : ''}
                          onChange={(v) =>
                            patchRow(i, { maxTokens: v === '' ? undefined : Number(v) })
                          }
                          placeholder={t('llmModels.maxTokensPlaceholder')}
                          style={{ width: '100%' }}
                        />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <Text theme="weak" style={{ fontSize: 12, display: 'block', marginBottom: 2 }}>
                          {t('llmModels.timeoutMsLabel')}
                        </Text>
                        <Input
                          value={r.timeoutMs != null ? String(r.timeoutMs) : ''}
                          onChange={(v) =>
                            patchRow(i, { timeoutMs: v === '' ? undefined : Number(v) })
                          }
                          placeholder={t('llmModels.timeoutMsPlaceholder')}
                          style={{ width: '100%' }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
              <Button onClick={addRow}>
                <AddIcon size={14} /> {t('llmModels.addModel')}
              </Button>
            </div>
          )}
        </Card.Body>
      </Card>

      <Card style={{ marginTop: 16 }}>
        <Card.Body>
          <Text theme="strong" style={{ display: 'block', marginBottom: 8 }}>
            {t('llmModels.thresholdTitle')}
          </Text>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, maxWidth: 560 }}>
            <Input
              value={thresholdText}
              onChange={(v) => setThresholdText(v)}
              style={{ width: 120 }}
            />
            <Text theme="weak">{t('llmModels.thresholdDesc')}</Text>
          </div>
        </Card.Body>
      </Card>

      <div style={{ marginTop: 20, display: 'flex', gap: 12 }}>
        <Button
          type="primary"
          loading={saving}
          onClick={() => {
            void handleSave();
          }}
        >
          {t('llmModels.save')}
        </Button>
        <Button onClick={() => void refresh()}>{t('llmModels.reload')}</Button>
      </div>
    </div>
  );
}
