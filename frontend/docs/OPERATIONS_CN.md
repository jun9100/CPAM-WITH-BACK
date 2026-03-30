# CPAMC 运维操作手册（gcphk / DB 优先版）

更新时间：2026-03-18

## 1. 目标

本文档沉淀以下运维动作：

1. `gcphk` 线上 API 用户限额 / 过期 / 模型白名单 drill
2. `runtime/api-user-usage.json` 一次性补录到 PostgreSQL
3. 将运行时限额数据源切换为 `db,backend,runtime`
4. 回滚与验证命令速查

## 0. 推荐部署方式

从现在开始，`gcphk` 推荐使用仓库脚本部署：

```bash
cd /Volumes/Data/vscode/CPAM
npm run deploy:gcphk
```

等价命令：

```bash
bash scripts/deploy_gcphk_preserve_env.sh \
  --host gcphk \
  --remote-dir /home/gcp/cpam-gcphk-clean
```

这样做的原因：

1. 不覆盖远端 `.env`
2. 不覆盖远端 `config.yaml`
3. 不删除 `auths/`、`logs/`、`runtime/`
4. 只重建 `cpamc-web`
5. 自动把现有 `cli-proxy-api` 接回当前 Compose 默认网络

禁止再直接对远端项目根目录执行类似下面的命令：

```bash
rsync -az --delete ./ gcphk:/home/gcp/cpam-gcphk-clean/
```

这类操作会误删远端 `.env`，从而导致：

1. `API_USER_MANAGEMENT_KEY` 丢失
2. 数据库连接串丢失
3. 前端显示“已连接”，但管理接口或 API 用户接口异常

## 2. 当前建议口径

生产建议：

```env
API_USER_USAGE_SOURCES=db,backend,runtime
```

说明：

1. `db`：作为运行时限额与历史聚合的主来源
2. `backend`：作为上游原生 usage 的回退来源
3. `runtime`：作为本地文件兜底

注意：

1. `cpamc_web` 的运行时限额判定会按 `API_USER_USAGE_SOURCES` 顺序取第一份可用快照。
2. `/v0/management/usage` 仍是后端 usage 接口，不等于 DB-first 后的运行时判定结果。

## 3. gcphk 快速定位

```bash
ssh gcphk
cd /home/gcp/cpam-gcphk

# Web 容器
docker ps --filter name=cpma-codex

# DB 容器
docker ps --filter name=cpam_db

# 健康检查
curl -sS http://127.0.0.1:18317/api/health
```

关键文件：

1. `config.yaml`
2. `.env`
3. `docker-compose.yml`
4. `runtime/api-user-usage.json`

## 4. 线上 drill 标准流程

### 4.1 模型白名单

1. 在 `config.yaml -> api-user-management.users[]` 中准备测试 key。
2. 给该 key 仅保留一个允许模型，例如 `gpt-5.3-codex`。
3. 验证：

```bash
curl -sS \
  -H "Authorization: Bearer <TEST_KEY>" \
  http://127.0.0.1:18317/v1/models
```

预期：

1. 只返回白名单中的模型
2. 不应返回其他 provider 模型

### 4.2 5 小时 / 7 天 / 总量限额

建议使用单独 drill key，避免污染正式客户数据。

示例策略：

1. `quota-metric: requests`
2. `limit-5h: 1`
3. `limit-weekly: 2`
4. `limit-total: 3`

验证：

```bash
cat >/tmp/drill_payload.json <<'JSON'
{"model":"gpt-5.3-codex","messages":[{"role":"user","content":"reply with ok"}],"max_completion_tokens":8}
JSON

curl -sS -D /tmp/r1.hdr -o /tmp/r1.body \
  -H "Authorization: Bearer <TEST_KEY>" \
  -H "Content-Type: application/json" \
  -X POST http://127.0.0.1:18317/v1/chat/completions \
  --data @/tmp/drill_payload.json

curl -sS -D /tmp/r2.hdr -o /tmp/r2.body \
  -H "Authorization: Bearer <TEST_KEY>" \
  -H "Content-Type: application/json" \
  -X POST http://127.0.0.1:18317/v1/chat/completions \
  --data @/tmp/drill_payload.json
```

预期：

1. 第 1 次请求成功
2. 第 2 次请求返回 `429`
3. 返回体包含 `limit_key`，例如 `limit-5h`

### 4.3 有效期

将测试 key 的 `expires-at` 临时改为过去时间后验证：

```bash
curl -sS -D /tmp/expired.hdr -o /tmp/expired.body \
  -H "Authorization: Bearer <TEST_KEY>" \
  http://127.0.0.1:18317/v1/models
```

预期：

1. 返回 `403`
2. `error=api_key_expired`

### 4.4 清理

1. 恢复 `config.yaml` 备份
2. 删除测试 key 对应的 DB 记录
3. 删除 runtime 中不需要保留的测试事件

## 5. runtime 历史数据补录到 PostgreSQL

脚本：

```bash
./scripts/migrate_runtime_usage_to_db.sh \
  --runtime-file runtime/api-user-usage.json \
  --db-container cpam-db
```

确认 dry-run 无误后执行：

```bash
./scripts/migrate_runtime_usage_to_db.sh \
  --runtime-file runtime/api-user-usage.json \
  --db-container cpam-db \
  --apply
```

特点：

1. 默认 dry-run
2. 幂等，可重复执行
3. 保留毫秒级时间戳
4. 兼容旧 runtime 事件缺少 `status_code/model`

补录前建议：

1. 备份原始 runtime 文件
2. 清理临时 drill key 的测试事件

## 6. 切换为 DB 优先

### 6.1 仓库默认值

仓库默认 compose 建议：

```yaml
API_USER_USAGE_SOURCES: ${API_USER_USAGE_SOURCES:-db,backend,runtime}
```

### 6.2 gcphk 线上切换

建议把实际值写入 `.env`，而不是只依赖 compose 默认值：

```bash
cd /home/gcp/cpam-gcphk
cp .env .env.bak.$(date -u +%Y%m%dT%H%M%SZ)

grep -q '^API_USER_USAGE_SOURCES=' .env \
  && sed -i 's/^API_USER_USAGE_SOURCES=.*/API_USER_USAGE_SOURCES=db,backend,runtime/' .env \
  || printf '\nAPI_USER_USAGE_SOURCES=db,backend,runtime\n' >> .env

docker compose up -d --force-recreate --no-deps cpamc_web
docker logs --tail 50 cpma-codex
```

预期日志中出现：

```text
api-user usage sources [db,backend,runtime]
```

## 7. DB-first 回归验证

### 7.1 证明运行时已改走 DB

推荐做一个“只在 DB 里预置用量”的临时 key 验证：

1. 在 `config.yaml` 中新增一个临时测试 key，设置：
   - `quota-metric: requests`
   - `limit-total: 1`
   - `available-models: [gpt-5.3-codex]`
2. 手工往 `cpam_api_user_usage_events` 插入 1 条该 key 的历史事件。
3. 不向 backend usage 注入任何该 key 的记录。
4. 对该 key 发起一次真实请求。

若已经切为 `db,backend,runtime`，预期：

1. 第一次请求就返回 `429 limit-total`
2. 这能证明限额判定优先使用了 DB，而不是 backend

### 7.2 常用检查

```bash
# 查看 DB 中某个 key 的事件数与 token 聚合
docker exec cpamgcphk-cpam_db-1 \
  psql -U cpamc -d cpamc \
  -c "select api_key, count(*), sum(tokens) from cpam_api_user_usage_events group by api_key;"

# 查看 web 容器当前环境
docker exec cpma-codex env | sort | grep API_USER_USAGE_SOURCES

# 查看启动日志中的 usage source
docker logs --tail 50 cpma-codex
```

## 8. 回滚

如切换后发现异常，可按以下顺序回滚：

1. 恢复 `.env` 备份
2. `docker compose up -d --force-recreate --no-deps cpamc_web`
3. 若是 drill 期间临时改过 `config.yaml`，恢复对应备份
4. 清理测试 key 对应的 DB / runtime 测试记录

## 9. 本次 gcphk 已验证结论

1. 模型白名单已在线验证通过
2. `limit-5h` 已在线返回真实 `429 quota_exceeded`
3. 已过期 key 已在线返回真实 `403 api_key_expired`
4. `runtime/api-user-usage.json` 历史数据已成功补录到 PostgreSQL
5. 迁移脚本已修正为真正幂等，重复执行不会继续插入重复事件
6. 在 `gcphk` 上已做过一次 DB-only 证明：
   - 临时 proof key 仅在 PostgreSQL 中预置了 `1` 次历史请求
   - backend usage 中没有该 key 的对应记录
   - 首次真实请求直接返回 `429 limit-total`
   - 这证明运行时限额判定已经按 `db,backend,runtime` 优先顺序工作
