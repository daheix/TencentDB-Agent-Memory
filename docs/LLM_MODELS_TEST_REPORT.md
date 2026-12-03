# LLM 多模型配置页 — 全量测试报告

> 本文档随 PR 提交，覆盖本轮 LLM 多模型备份配置功能的全部测试用例设计与执行结果。
> 测试目标：验证 failover 切换、探测端点、apiKey 环境变量替换与回退、前端配置页
> （布局/探测/自动填写/i18n 插值）的正确性。

## 1. 测试体系结构

三层测试，各层执行者唯一（`npm`/`bash` 一键触发）：

| 层 | 位置 | 框架 | 执行入口 |
|---|---|---|---|
| 单元测试（failover 切换逻辑） | `MemoryCore/__tests__/llm-runner-failover.test.ts` | vitest | `cd MemoryCore && npx vitest run` |
| 后端 API 测试（面板路由） | `MemoryPanel/tests/llm-models.test.ts` | vitest | `cd MemoryPanel && npx vitest run` |
| 前端测试（API 客户端 + 组件 + i18n） | `MemoryPanel/web/tests/llm-models-{i18n,api,panel}.test.{ts,tsx}` | vitest + jsdom | `cd MemoryPanel/web && npx vitest run` |
| 真实面板 e2e（端到端 HTTP） | `MemoryPanel/tests/panel/e2e-llm-models.sh` | curl + python3 | `cd MemoryPanel && npm run test:llm-models:e2e` |

## 2. 全量用例设计与结果

执行时间：2026-12-04。结果：**41/41 通过（含 e2e 8 项，合计 49 项检查全过）**。

### 2.1 MemoryCore — failover 单元测试（`__tests__/llm-runner-failover.test.ts`）

策略：mock 全局 fetch（AI SDK 底层 HTTP），按 baseUrl 区分模型成败；400 响应触发
`APICallError`，run() catch 后走 failover 路径。`report` 模块替换为 no-op。

| 编号 | 用例 | 验证点 | 结果 |
|---|---|---|---|
| FO-01 | 连续 3 次失败 → 循环切换下一个模型，新模型重试成功 | 达阈值切换 + 切换日志 `A -> B` | ✓ |
| FO-02 | 末尾模型连续失败 → 循环切回开头模型 | 切换链发生（至少一次 failover 日志） | ✓ |
| FO-03 | 成功后连续失败计数清零，重新累计 | 清零后需再失败 3 次才切换（否则第 4 次即切） | ✓ |
| FO-04 | 所有模型均连续失败 → 防死循环放弃重试 | 日志含「所有模型均连续失败，放弃重试」 | ✓ |
| FO-05 | 模块级共享状态跨 runner 实例延续 | 同配置签名新实例延续 activeIndex，不再请求旧模型（按 fetch 调用时序验证） | ✓ |
| FO-06 | 单模型列表不触发切换 | 连续 5 次失败无任何切换日志 | ✓ |
| FO-07 | 首次调用成功不切换 | 成功无切换日志 | ✓ |

### 2.2 MemoryPanel 后端 — 面板路由 API 测试（`tests/llm-models.test.ts`）

策略：HOME 隔离临时目录（llm-models.json 落临时区，模块在 stubEnv 后动态 import）；
`node:child_process.execSync` 全 mock（防真实 systemctl 重启 core）；全局 fetch 按用例
stub。路由挂载在真实 Hono 应用上，走真实中间件与信封序列化。

| 编号 | 用例 | 验证点 | 结果 |
|---|---|---|---|
| API-01 | GET 模型列表（json 存在） | 返回掩码配置 + core 状态 + 配置文件路径 | ✓ |
| API-02 | GET 模型列表（文件不存在） | 默认空列表 + failoverThreshold=3 | ✓ |
| API-03 | GET 模型列表（非法条目） | 缺 model/空 model/null 条目被过滤 | ✓ |
| API-04 | POST 保存（合法输入） | 写 llm-models.json + 渲染 yaml（model/baseUrl/maxTokens）+ 返回成功 | ✓ |
| API-05 | POST 保存（空模型列表） | 400 校验失败 | ✓ |
| API-06 | POST 保存（模型缺 model） | 400 校验失败 | ✓ |
| API-07 | POST 保存（yaml 不存在） | 404 + 明确错误消息 | ✓ |
| API-08 | POST 探测（model 为空） | 400 + 「model 不能为空」 | ✓ |
| API-09 | 探测成功（目录命中 + chat 成功） | available/inCatalog/capability 全字段（displayName/contextLength/maxOutputTokens/reasoning/toolCall）+ 两个探测请求 | ✓ |
| API-10 | 探测目录未命中 | inCatalog=false、capability=null；available 由真实 chat 判定 | ✓ |
| API-11 | 探测 401 | error 含 `GET /models → HTTP 401` 与 chat 401 | ✓ |
| API-12 | 探测网络失败（fetch 抛错） | error 含 `GET /models 失败` 与 `POST /chat/completions 失败` | ✓ |
| API-13 | apiKey `${VAR}` 环境变量替换 | yaml 顶层 `${TEST_PROBE_KEY}` → 请求带替换值，不带字面量 | ✓ |
| API-14 | apiKey 回退（请求不带 key） | 回退顶层 `llm.apiKey` 明文 | ✓ |
| API-15 | baseUrl 回退（请求不带 baseUrl） | 用顶层 `llm.baseUrl` | ✓ |
| API-16 | 未配置 baseUrl（行内+顶层均缺） | 明确错误「未配置 baseUrl」 | ✓ |
| API-17 | 请求体 apiKey 含掩码 `****` | 视为未提供 → 回退顶层 | ✓ |
| API-18 | maskKey 掩码规则 | 短 key 全掩 `****`；长 key 前4****后4（经 GET 接口验证） | ✓ |

### 2.3 web 前端 — i18n 资源测试（`tests/llm-models-i18n.test.ts`）

| 编号 | 用例 | 验证点 | 结果 |
|---|---|---|---|
| FE-I18N-01 | zh-CN 无单花括号占位符残留 | llmModels.* 全部无 `{name}` 格式（i18next 插值失效回归） | ✓ |
| FE-I18N-02 | en-US 无单花括号占位符残留 + 中英键集合一致 | 同上 + 键对齐 | ✓ |
| FE-I18N-03 | 探测相关键齐备且占位符为双花括号 | probe/probing/probeAvailable/probeUnavailable/capability/coreStatus/saved/orderHint | ✓ |
| FE-I18N-04 | 真实 i18next 实例插值（端到端） | probeAvailable/probeUnavailable/capability/coreStatus/saved 插值结果正确 | ✓ |

### 2.4 web 前端 — API 客户端测试（`tests/llm-models-api.test.ts`）

| 编号 | 用例 | 验证点 | 结果 |
|---|---|---|---|
| FE-API-01 | getLlmModels | GET `/api/v1/llm/models` + 信封解包 | ✓ |
| FE-API-02 | saveLlmModels | POST 路径 + body 透传 + 解包 | ✓ |
| FE-API-03 | probeLlmModel | POST `/probe` 路径 + 必填/可选字段构造 | ✓ |
| FE-API-04 | probeLlmModel 可选字段缺省 | body 只含 model | ✓ |
| FE-API-05 | 信封 code≠0 | 抛 ApiError，rawMessage 为服务端 message | ✓ |
| FE-API-06 | HTTP 401 | 抛 ApiError + 发出 `auth:unauthorized` 事件 | ✓ |

### 2.5 web 前端 — 组件交互测试（`tests/llm-models-panel.test.tsx`）

环境：jsdom + react-dom/client + act；i18next 真实实例（zh-CN 资源，验证插值）；
API 模块与 tea-bridge 以 `vi.mock` 注入。

| 编号 | 用例 | 验证点 | 结果 |
|---|---|---|---|
| FE-PANEL-01 | 初始渲染 | 模型行、四参数标签（Base URL/API Key/Max Tokens/超时）、探测按钮、主模型/备用提示、Core 状态 Alert 插值 | ✓ |
| FE-PANEL-02 | 探测成功 | 请求参数正确（掩码/空 key 不传）+ 结果展示（可用/能力行）+ maxTokens 自动填 4096 | ✓ |
| FE-PANEL-03 | maxTokens 自动填封顶 | 能力 32768 → 填 8192（AUTO_MAX_TOKENS_CAP） | ✓ |
| FE-PANEL-04 | 用户已填 maxTokens 不覆盖 | 保持 100；掩码 key 不传 | ✓ |
| FE-PANEL-05 | 探测失败 | 展示「不可用：错误信息」+「未在目录中找到」；不自动填 | ✓ |
| FE-PANEL-06 | 空模型名防护 | 探测按钮禁用不发请求；保存触发「必须填写模型名」提示 | ✓ |
| FE-PANEL-07 | 保存数据清洗 | 掩码 apiKey 不提交；成功消息插值（`配置已保存（1 个模型）`） | ✓ |

### 2.6 真实面板 e2e（`tests/panel/e2e-llm-models.sh`）

对运行中的真实面板（127.0.0.1:8125）与真实网关执行端到端 HTTP 验证：

| 编号 | 用例 | 验证点 | 结果 |
|---|---|---|---|
| E2E-01a | GET 模型列表信封 code=0 | 真实面板 | ✓ |
| E2E-01b | 模型列表非空（3 项） | 真实面板 | ✓ |
| E2E-01c | core 服务 active | 真实面板 | ✓ |
| E2E-02 | 探测主模型可用 | 真实网关两步探测 | ✓ |
| E2E-03a | 探测空 model → HTTP 400 | 校验路径 | ✓ |
| E2E-03b | 错误消息含 model | 校验消息 | ✓ |
| E2E-04a | 探测未知模型信封 code=0 | 探测不报错 | ✓ |
| E2E-04b | 未知模型 available=false | 如实返回 | ✓ |

## 3. 复算命令

```bash
# 单元 + API（依赖已装，仓库内直接跑）
cd ~/TencentDB-Agent-Memory/MemoryCore && npx vitest run                      # FO-01~07
cd ~/TencentDB-Agent-Memory/MemoryPanel && npx vitest run                     # API-01~18

# 前端（需先安装 vitest：已在 devDependencies）
cd ~/TencentDB-Agent-Memory/MemoryPanel/web && npm run test:llm-models         # FE-* 17 项

# 真实面板 e2e（面板须已启动：tdai-memory-panel.service，127.0.0.1:8125）
cd ~/TencentDB-Agent-Memory/MemoryPanel && npm run test:llm-models:e2e         # E2E-* 8 项
```

## 4. 功能点 ↔ 用例覆盖矩阵

| 功能点 | 覆盖用例 |
|---|---|
| failover 连续 N 次失败循环切换 | FO-01/02/03/07 |
| failover 防死循环 | FO-04 |
| failover 模块级共享状态跨实例 | FO-05 |
| 单模型不切换 | FO-06 |
| 模型列表读取/过滤/默认 | API-01/02/03 |
| 配置保存（写 json + 渲染 yaml + 重启） | API-04/05/06/07 |
| apiKey 掩码 | API-01（API-18）、FE-PANEL-04/07 |
| 探测：目录能力 + chat 可用性 | API-09/10/11/12、E2E-02/04 |
| apiKey `${VAR}` 环境变量替换 | API-13 |
| apiKey 缺省回退顶层 | API-14/17 |
| baseUrl 缺省回退顶层 | API-15 |
| baseUrl 缺失明确报错 | API-16 |
| 探测空 model 校验 | API-08、E2E-03 |
| i18n 双花括号插值（修复回归） | FE-I18N-01~04 |
| 前端探测交互 + maxTokens 自动填写/封顶 | FE-PANEL-02/03/04/05 |
| 前端布局与 Core 状态展示 | FE-PANEL-01 |
| 前端保存清洗与成功提示 | FE-PANEL-07 |
| 前端空模型名防护 | FE-PANEL-06 |
| 真实面板端到端 | E2E-01~04 |

## 5. 结论

- 单元 + API + 组件 + e2e 四层共 **49 项检查全部通过**，无跳过、无失败。
- 覆盖本轮全部改动：failover 模块级共享（caf3a9c）、LLM 多模型配置页
  （12fd43a）、探测功能与 i18n 插值修复（fe0c57a）、apiKey 环境变量替换与回退
  （ae7c2af）。
- 测试为回归防护：后续改动破坏上述任一行为，对应用例将直接失败。
