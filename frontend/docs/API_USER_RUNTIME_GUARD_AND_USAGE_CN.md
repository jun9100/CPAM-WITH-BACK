# API 用户运行时限制与统计（交付草案）

更新时间：2026-03-17
状态：草案（等待 Agent2/Agent3 最终结果回填）

## 1. 目标

本文档用于说明 CPAMC 在 API 用户管理场景中的以下能力：

1. 运行时限制（enforcement）
- 有效期限制（`expires-at`）
- 用量限制（`limit-5h`、`limit-weekly`、`limit-total`、`quota-limit`）
- 模型范围限制（`available-models`）

2. 统计可观测（observability）
- 请求数
- Token 数
- 额度消耗
- 失败率
- 最近使用时间

## 2. 现状架构（问题背景）

当前链路：

1. 前端（API 用户管理页）将用户配置写入 `config.yaml` 的自定义段：
- `api-user-management.users[]`

2. `cli-proxy-api` 运行时主要识别：
- `api-keys`
- 标准 provider 配置

3. 自定义段中的额度/统计字段在上游后端并非原生 enforcement 规则。

结论：
- 若未在 CPAMC 网关层补充 enforcement，则“页面配置存在，但运行时不生效”。

## 3. 数据模型（约定）

`config.yaml` 中 API 用户字段（关键项）：

- `api-key`: 用户 API Key
- `enabled`: 是否启用
- `created-at`: 创建时间
- `expires-at`: 过期时间
- `valid-days`: 有效天数（可用于推导过期）
- `quota-metric`: `tokens` 或 `requests`
- `quota-limit`: 基础额度
- `limit-5h`: 5 小时窗口限制
- `limit-weekly`: 7 天窗口限制
- `limit-total`: 累计总限制
- `available-models`: 可用模型白名单

## 4. 运行时限制设计（目标设计）

建议在 `cpamc_web` 代理层执行统一策略（不依赖上游后端升级）：

1. 请求入口
- 拦截所有 `/v1/*` 请求。
- 通过 `Authorization: Bearer <api_key>` 识别用户。

2. 有效期判断
- 若 `enabled=false` 或当前时间超过 `expires-at`，直接拒绝（403）。

3. 模型限制
- `/v1/models`：返回结果按 `available-models` 过滤。
- 带 `model` 的请求：若模型不在白名单，返回 403。

4. 用量限制
- 按 API key 统计：
  - 5h 窗口用量
  - 7d 窗口用量
  - 累计总用量
- 当超限时拒绝请求（429/403，建议统一返回结构）。

5. 统计回写
- 记录成功/失败、请求数、Token、最近使用时间。
- 供 API 用户管理页读取并展示。

## 5. 配置项（容器）

建议（或已使用）环境变量：

- `BACKEND_BASE_URL`
- `API_USER_CONFIG_PATH`（指向挂载的 `config.yaml`）
- `API_USER_POLICY_CACHE_MS`（策略缓存周期）

可选新增（如实现统计持久化）：

- `API_USER_USAGE_STATE_PATH`（如 `/app/api-user-usage.json`）
- `API_USER_USAGE_FLUSH_MS`（统计刷盘周期）

挂载建议：

- `./config.yaml:/app/backend-config.yaml:ro`
- `./state:/app/state`（若需要持久化统计）

## 6. 已知限制

1. 上游 `cli-proxy-api` 对 `api-user-management` 非原生支持。
2. 若只做前端展示，不做网关 enforcement，限制不会真正生效。
3. 若统计只保存在内存，容器重启后会丢失；生产建议启用文件持久化。
4. 多实例部署时需统一状态存储，否则窗口统计会不一致。

## 7. 验证步骤

### 7.1 本地容器验证（使用 gcphk 数据）

1. 从 `gcphk` 拉取当前 `config.yaml`。
2. 在本地 `docker compose` 启动 `cpamc_web + cli_proxy_api_cpam`。
3. 使用目标 key 做以下验证：
- 允许模型请求：应成功
- 禁止模型请求：应 403
- 过期用户请求：应 403
- 连续请求压测触发 `5h/7d/total`：应拒绝
- 查询管理页统计：请求数/Token/失败率/最近使用应变化

### 7.2 gcphk 线上验证

1. 查看配置生效：`config.yaml` 与容器环境。
2. 对同一 key 连续调用：
- 观察是否触发额度拦截
- 观察统计字段是否更新
3. 重启容器后复测：
- 若启用持久化，统计应保留
- 若未启用持久化，记录风险

## 8. 结果回填（待 Agent2/Agent3）

### 8.1 Agent2（实现）

- [待回填] 代码文件变更清单
- [待回填] 关键逻辑与返回码约定

### 8.2 Agent3（测试）

- [待回填] 本地容器测试结果
- [待回填] gcphk 线上测试结果
- [待回填] 边界场景结果（超限、过期、失败率统计）

## 9. 运维建议

1. 先灰度开启 enforcement（单 key 观察）。
2. 为统计状态加定期备份。
3. 增加告警：
- 超限拒绝率异常升高
- 统计写入失败
- 配置解析失败

