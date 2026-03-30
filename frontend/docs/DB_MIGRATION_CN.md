# CPAMC 数据库迁移（最小可用版）

## 目标

将 API 用户策略与运行时用量事件落库（PostgreSQL），用于后续稳定做限额、统计、审计与导出。

## 已落地内容

1. `docker-compose.yml` 新增 `cpam-db` 服务（PostgreSQL 16）。
2. `docker/postgres/init/001_cpamc.sql` 初始化表结构：
   - `cpam_api_user_policies`
   - `cpam_api_user_usage_events`
3. `cpamc-web` 新增数据库能力（`docker/server.mjs`）：
   - 启动自动建表（幂等）。
   - 从 `config.yaml` 的 `api-user-management` 同步策略到 `cpam_api_user_policies`。
   - 运行时请求事件写入 `cpam_api_user_usage_events`。
   - 配额检查支持多数据源优先级：`backend,db,runtime`。

## 关键环境变量

1. `DATABASE_URL`：例如 `postgresql://cpamc:cpamc_dev_password@cpam-db:5432/cpamc`
2. `API_USER_DB_ENABLED`：是否启用数据库能力（默认 `true`）
3. `API_USER_DB_POLICY_SYNC`：是否同步配置策略入库（默认 `true`）
4. `API_USER_USAGE_SOURCES`：额度计算数据源优先级（默认 `db,backend,runtime`）
5. `API_USER_MANAGEMENT_KEY`：若使用 `backend` 数据源，需要配置管理密钥

## 推荐切换步骤

1. 先在测试环境启动：
   - `docker compose up -d --build`
2. 校验表结构：
   - `docker exec cpam-db psql -U cpamc -d cpamc -c '\dt'`
3. 发送少量请求后验证事件入库：
   - `docker exec cpam-db psql -U cpamc -d cpamc -c "select api_key, count(*), sum(tokens) from cpam_api_user_usage_events group by api_key;"`
4. 观察配额行为与页面统计是否一致，再灰度到生产。

## 一次性补录 runtime 历史数据

当项目已经上线一段时间，`runtime/api-user-usage.json` 中往往已经累计了部分历史事件。为了让 PostgreSQL 中的 `5h / 7d / 总量` 统计更完整，可以使用仓库内置脚本进行一次性补录：

```bash
# 1) 先 dry-run 看解析结果
./scripts/migrate_runtime_usage_to_db.sh \
  --runtime-file runtime/api-user-usage.json \
  --db-container cpam-db

# 2) 确认后执行导入
./scripts/migrate_runtime_usage_to_db.sh \
  --runtime-file runtime/api-user-usage.json \
  --db-container cpam-db \
  --apply
```

### 脚本特点

1. 默认 dry-run，不加 `--apply` 不会写库。
2. 支持 `--batch-size`，适合大文件分批导入。
3. 保留毫秒级时间戳，避免把同一秒内的不同事件错误合并。
4. 对 runtime 事件缺少 `status_code` / `model` 的旧格式兼容处理。
5. 可重复执行；已导入事件会被跳过，不会持续重复累加。

### 线上使用建议

1. 先备份原始 `runtime/api-user-usage.json`。
2. 若刚做过临时 drill 或测试 key 验证，先清掉不需要保留的测试事件，再执行导入。
3. 导入完成后，检查：
   - `cpam_api_user_usage_events` 总行数
   - 目标 API key 的 `count(*) / sum(tokens)`
   - 管理页展示是否与预期一致
4. 若当前 `API_USER_USAGE_SOURCES=db,backend,runtime`，运行时限额会优先读取 PostgreSQL；`backend` 与 `runtime` 作为回退来源。
5. `/v0/management/usage` 仍可能返回后端原始统计，因此它适合做上游侧观察，但不应单独作为 DB-first 限额是否生效的唯一依据。

## 说明

1. 当前仍保留文件存储回退（`API_USER_USAGE_STORE_PATH`），避免数据库短暂不可用时完全失效。
2. 若要完全数据库化，下一步可把 API 用户管理的“读/写”也直接切到 DB（不再依赖 `config.yaml` 作为策略源）。
