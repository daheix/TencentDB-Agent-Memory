/**
 * LlmModelsPanel — LLM 多模型备份列表配置主面板。
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, Button, Text, Justify, H3, Input, Alert } from 'tea-component';
import { AddIcon, DeleteIcon, ArrowUpIcon, ArrowDownIcon } from 'tea-icons-react';
import { getLlmModels, saveLlmModels, type LlmModelItem } from '@/lib/api/llm-models';
import { tea } from '@/lib/tea-bridge';

/** 表单中的模型行（apiKey 编辑态：掩码值或用户输入的新值） */
interface EditRow extends LlmModelItem {}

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
              {rows.map((r, i) => (
                <div
                  key={i}
                  style={{
                    border: '1px solid var(--td-border-color, #e3e6eb)',
                    borderRadius: 8,
                    padding: 12,
                    display: 'grid',
                    gridTemplateColumns: '1.4fr 1.6fr 1fr 0.6fr 0.5fr auto',
                    gap: 8,
                    alignItems: 'center',
                  }}
                >
                  <div style={{ gridColumn: '1 / 2' }}>
                    <Input
                      value={r.model}
                      onChange={(v) => patchRow(i, { model: v })}
                      placeholder={t('llmModels.modelPlaceholder')}
                    />
                    <Text theme="weak" style={{ fontSize: 12 }}>
                      {i === 0 ? t('llmModels.primaryHint') : t('llmModels.orderHint', { n: i + 1 })}
                    </Text>
                  </div>
                  <Input
                    value={r.baseUrl ?? ''}
                    onChange={(v) => patchRow(i, { baseUrl: v })}
                    placeholder="https://.../v1"
                  />
                  <Input
                    value={r.apiKey ?? ''}
                    onChange={(v) => patchRow(i, { apiKey: v })}
                    placeholder={t('llmModels.apiKeyPlaceholder')}
                  />
                  <Input
                    value={r.maxTokens != null ? String(r.maxTokens) : ''}
                    onChange={(v) =>
                      patchRow(i, { maxTokens: v === '' ? undefined : Number(v) })
                    }
                    placeholder="4096"
                  />
                  <Input
                    value={r.timeoutMs != null ? String(r.timeoutMs) : ''}
                    onChange={(v) =>
                      patchRow(i, { timeoutMs: v === '' ? undefined : Number(v) })
                    }
                    placeholder="120000"
                  />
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
              ))}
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
