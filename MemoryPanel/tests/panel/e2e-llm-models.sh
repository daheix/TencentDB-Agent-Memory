#!/usr/bin/env bash
# e2e-llm-models.sh — LLM 多模型配置页真实面板端到端测试
#
# 对运行中的真实面板（默认 http://127.0.0.1:8125）验证端到端行为：
#   E2E-01 GET /api/v1/llm/models → 200 + 模型列表 + core 状态
#   E2E-02 POST /llm/models/probe 主模型 → available:true（真实网关）
#   E2E-03 POST /llm/models/probe 空 model → 400 校验
#   E2E-04 POST /llm/models/probe 未知模型 → 如实返回不可用或目录未命中
#
# 运行：bash tests/panel/e2e-llm-models.sh [baseUrl]
# 退出码：0=全过；1=存在失败；2=面板不可达
set -u

BASE="${1:-http://127.0.0.1:8125}"
PASS=0
FAIL=0

check() { # check <用例名> <期望> <实际>
  if [ "$2" = "$3" ]; then
    echo "  ✓ $1"
    PASS=$((PASS + 1))
  else
    echo "  ✗ $1 — 期望: $2 / 实际: $3"
    FAIL=$((FAIL + 1))
  fi
}

echo "== 面板可达性 =="
if ! curl -s -m 5 -o /dev/null "$BASE/"; then
  echo "面板不可达: $BASE（请确认 tdai-memory-panel.service 已启动）"
  exit 2
fi

echo "== E2E-01: GET 模型列表 =="
LIST=$(curl -s -m 10 "$BASE/api/v1/llm/models")
CODE=$(printf '%s' "$LIST" | python3 -c "import json,sys; print(json.load(sys.stdin)['code'])" 2>/dev/null || echo "ERR")
check "E2E-01a 信封 code=0" "0" "$CODE"
MODELS=$(printf '%s' "$LIST" | python3 -c "import json,sys; d=json.load(sys.stdin)['data']; print(len(d['config']['models']))" 2>/dev/null || echo "ERR")
check "E2E-01b 模型列表非空" "3" "$MODELS"
CORE=$(printf '%s' "$LIST" | python3 -c "import json,sys; print(json.load(sys.stdin)['data']['coreService'])" 2>/dev/null || echo "ERR")
check "E2E-01c core 服务 active" "active" "$CORE"

echo "== E2E-02: 探测主模型（真实网关）=="
PRIMARY=$(printf '%s' "$LIST" | python3 -c "import json,sys; print(json.load(sys.stdin)['data']['config']['models'][0]['model'])" 2>/dev/null || echo "")
PROBE=$(curl -s -m 45 -X POST "$BASE/api/v1/llm/models/probe" -H 'Content-Type: application/json' \
  -d "{\"model\":\"$PRIMARY\"}")
AVAIL=$(printf '%s' "$PROBE" | python3 -c "import json,sys; print(json.load(sys.stdin)['data']['available'])" 2>/dev/null || echo "ERR")
check "E2E-02 主模型探测可用" "True" "$AVAIL"

echo "== E2E-03: 探测空 model → 400 =="
STATUS=$(curl -s -m 10 -o /tmp/opencode/e2e-probe-empty.json -w '%{http_code}' -X POST "$BASE/api/v1/llm/models/probe" \
  -H 'Content-Type: application/json' -d '{"model":""}')
check "E2E-03a HTTP 400" "400" "$STATUS"
MSG=$(cat /tmp/opencode/e2e-probe-empty.json | python3 -c "import json,sys; print(json.load(sys.stdin)['message'])" 2>/dev/null || echo "ERR")
case "$MSG" in *model*) check "E2E-03b 错误消息含 model" "ok" "ok";; *) check "E2E-03b 错误消息含 model" "ok" "bad: $MSG";; esac

echo "== E2E-04: 探测未知模型 → 如实返回 =="
UNKNOWN=$(curl -s -m 45 -X POST "$BASE/api/v1/llm/models/probe" -H 'Content-Type: application/json' \
  -d '{"model":"group/definitely-not-exists"}')
UNK_CODE=$(printf '%s' "$UNKNOWN" | python3 -c "import json,sys; print(json.load(sys.stdin)['code'])" 2>/dev/null || echo "ERR")
check "E2E-04a 信封 code=0（探测不报错）" "0" "$UNK_CODE"
UNK_AVAIL=$(printf '%s' "$UNKNOWN" | python3 -c "import json,sys; print(json.load(sys.stdin)['data']['available'])" 2>/dev/null || echo "ERR")
check "E2E-04b 未知模型 available=false" "False" "$UNK_AVAIL"

echo
echo "── e2e-llm-models: $PASS 通过 / $FAIL 失败 ──"
[ "$FAIL" -eq 0 ] || exit 1
