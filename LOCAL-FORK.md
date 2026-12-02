# 自有 Fork 定制分支说明（local/our-deploy）

本分支 = 官方 `feat/server_team` 基线 + 我们的本地定制提交，长期保存在 fork：`daheix/TencentDB-Agent-Memory`。

## 已包含的定制提交
- 深色主题（MemoryPanel Web，全体深色，对应官方 issue #2080）
- 本地首登免密 / 首个登录者默认管理员（/api/v1/meta/local-admin，对应 #2081）
- 本地部署定制：`.npmrc`（npmmirror 镜像 + 构建白名单）、`MemoryCore/pnpm-workspace.yaml` allowBuilds、`MemoryCore/package.json` onlyBuiltDependencies、`MemoryCore/tdai-gateway.yaml`（统一配置：embedding 指向本地 8430 / llm 复用）/ `MemoryCore/scripts/start-local-gateway.ts`（本地启动脚本）

## 角色
- `origin` = 官方 `TencentCloud/TencentDB-Agent-Memory`
- `fork`   = 我们自己的 `daheix/TencentDB-Agent-Memory`

## 以后如何继续升级（保留我们的提交）
```bash
cd ~/TencentDB-Agent-Memory
git fetch origin                       # 拉官方最新
git checkout local/our-deploy
git rebase origin/feat/server_team     # 或 merge，保留本地定制提交在其上
# 如有冲突：解决后 git add -A && git rebase --continue
git push fork local/our-deploy         # 更新自有 fork
```
必要时再对官方开 PR（源分支可挑取单个 commit）。
