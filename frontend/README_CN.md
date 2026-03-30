# CLI Proxy API 管理中心

用于管理与故障排查 **CLI Proxy API** 的单文件 Web UI（React + TypeScript），通过 **Management API** 完成配置、凭据、日志与统计等管理操作。

[English](README.md)

**主项目**: https://github.com/router-for-me/CLIProxyAPI  
**示例地址**: https://remote.router-for.me/  
**最低版本要求**: ≥ 6.8.0（推荐 ≥ 6.8.15）

从6.0.19版本开始，Web UI 随主程序一起提供；服务运行后，通过 API 端口上的"/management.html"访问它。

## 这是什么（以及不是什么）

- 本仓库只包含 Web 管理界面本身，通过 CLI Proxy API 的 **Management API**（`/v0/management`）读取/修改配置、上传凭据、查看日志与使用统计。
- 它 **不是** 代理本体，不参与流量转发。

## 快速开始

### 方式 A：使用 CLI Proxy API 自带的 Web UI（推荐）

1. 启动 CLI Proxy API 服务。
2. 打开：`http://<host>:<api_port>/management.html`
3. 输入 **管理密钥** 并连接。

页面会根据当前地址自动推断 API 地址，也支持手动修改。

### 方式 B：开发调试

```bash
npm install
npm run dev
```

打开 `http://localhost:5173`，然后连接到你的 CLI Proxy API 后端实例。

### 方式 C：构建单文件 HTML

```bash
npm install
npm run build
```

- 构建产物：`dist/index.html`（资源已全部内联）。
- 在 CLI Proxy API 的发布流程里会重命名为 `management.html`。
- 本地预览：`npm run preview`

提示：直接用 `file://` 打开 `dist/index.html` 可能遇到浏览器 CORS 限制；更稳妥的方式是用预览/静态服务器打开。

### 方式 D：Docker 启动前端（可选）

```bash
# 可选：指定后端 CLI Proxy API 地址（不要带 /v0/management）
export BACKEND_BASE_URL=http://host.docker.internal:8317

docker compose up -d --build
```

- 默认访问地址：`http://127.0.0.1:18080`
- 当 `BACKEND_BASE_URL` 未配置时，容器不会代理管理接口，请在登录页把 API 地址填为真实后端地址。

### 方式 E：按正确方式部署到 gcphk（保留远端 `.env`）

推荐使用仓库内脚本，而不是直接对远端项目根目录执行 `rsync --delete`。

```bash
npm run deploy:gcphk
```

或手动指定：

```bash
bash scripts/deploy_gcphk_preserve_env.sh \
  --host gcphk \
  --remote-dir /home/gcp/cpam-gcphk-clean
```

该脚本只会同步这些“可安全覆盖”的文件：

1. `dist/`
2. `Dockerfile`
3. `docker-compose.yml`
4. `docker/server.mjs`

它会保留远端运行态文件：

1. `.env`
2. `config.yaml`
3. `auths/`
4. `logs/`
5. `runtime/`

并且会自动：

1. 重建 `cpamc-web`
2. 将现有 `cli-proxy-api` 接回当前 Compose 默认网络

这可以避免再次出现：

1. 远端 `.env` 被本地同步误删
2. `API_USER_MANAGEMENT_KEY` 丢失
3. `cpma-codex -> cli-proxy-api` 回源 `502`

## 连接说明

### API 地址怎么填

以下格式均可，Web UI 会自动归一化：

- `localhost:8317`
- `http://192.168.1.10:8317`
- `https://example.com:8317`
- `http://example.com:8317/v0/management`（也可填写，后缀会被自动去除）

### 管理密钥（注意：不是 API Keys）

管理密钥会以如下方式随请求发送：

- `Authorization: Bearer <MANAGEMENT_KEY>`（默认）

这与 Web UI 中"API Keys"页面管理的 `api-keys` 不同：后者是代理对外接口（如 OpenAI 兼容接口）给客户端使用的鉴权 key。

### 远程管理

当你从非 localhost 的浏览器访问时，服务端通常需要开启远程管理（例如 `allow-remote-management: true`）。  

## 连接区切换源与兼容性说明

- 登录后，右上角当前连接信息区域可直接作为“管理后端源切换”入口，适合在多个 CLI Proxy API 管理端之间快速切换。
- 这项能力面向提供 CLI Proxy API **Management API** 的后端，例如 `cpam-codex`、`cpam-qwen` 这类实例。
- `grok2api` 这类仅提供 OpenAI 兼容接口的服务，不具备完整 `/v0/management/*` 管理接口，因此不能作为“完整管理源”切换目标；当前更适合作为上游提供商或参考源。

### `HEAD /management.html` 与 `GET /management.html`

- 某些原版 CLI Proxy API 部署会出现：`HEAD /management.html` 返回 `404`，但 `GET /management.html` 返回 `200` 且页面可正常打开。
- 这通常是上游服务对 `HEAD` 方法支持不完整，不代表管理页或反向代理已经损坏。
- 因此，反代验收与健康检查请优先使用 `GET /management.html`，不要仅凭 `HEAD /management.html` 的 `404` 判断故障。

## 功能一览（按页面对应）

- **仪表盘**：连接状态、服务版本/构建时间、关键数量概览、可用模型概览。
- **基础设置**：调试开关、代理 URL、请求重试、配额回退（达到上限时切换项目或预览模型）、使用统计、请求日志、文件日志、WebSocket 鉴权。
- **API Keys**：管理代理 `api-keys`（增/改/删）。
- **API 用户管理**：独立页面统一维护购买 API 的用户（名称、备注名、API Key、建立时间、有效期天数、过期时间、启用状态、额度类型与额度值），并支持每个用户单独设置 `5小时 / 每周 / 总用量` 限额；支持自动生成 API Key、按用户选择可使用模型；支持导入现有 `api-keys`，保存时仅同步“启用且未过期”的用户到服务端 `api-keys`。新建用户默认策略为 `tokens` 计量，`quotaLimit`、`limit-5h`、`limit-weekly`、`limit-total` 默认均为 `0`（不限制）。旧版本曾错误预填 `300000 / 5000 / 50000 / 300000`，当前页面在仅调整 `quotaLimit` 且识别到这组 legacy 默认值时，会自动清空这些旧窗口限额，避免“加额度后仍被旧总量限制卡住”。只有负数或非数字才视为非法值。在 Docker 代理模式下，`cpamc_web` 会根据 `api-user-management` 执行运行时强制策略：模型白名单过滤、过期/禁用拦截，以及 `5小时 / 7天 / 总量 / quota-limit` 额度限制。
- **AI 提供商**：
  - Gemini/Codex/Claude/Vertex 配置（Base URL、Headers、代理、模型别名、排除模型、Prefix）。
  - OpenAI 兼容提供商（多 Key、Header、自助从 `/v1/models` 拉取并导入模型别名、可选浏览器侧 `chat/completions` 测试）。
  - Ampcode 集成（上游地址/密钥、强制映射、模型映射表）。
- **认证文件**：上传/下载/删除 JSON 凭据，筛选/搜索/分页，标记 runtime-only；查看单个凭据可用模型（依赖后端支持）；管理 OAuth 排除模型（支持 `*` 通配符）；配置 OAuth 模型别名映射。
- **OAuth**：对支持的提供商发起 OAuth/设备码流程，轮询状态；可选提交回调 `redirect_url`；包含 iFlow Cookie 导入。
- **TG 模块**：配置 Telegram Bot 相关参数与自动命令模板（新增 API 账号、查询剩余时间、查询剩余用量）。`add` 命令支持附带模型列表（`models_csv`，用 `,` 或 `|` 分隔）并同步写入该 API 账号的可使用模型；提供页面内命令执行器用于调试。
- **配额管理**：管理 Claude、Antigravity、Codex、Gemini CLI 等提供商的配额上限与使用情况。
- **使用统计**：按小时/天图表、按 API 与按模型统计、缓存/推理 Token 拆分、RPM/TPM 时间窗、可选本地保存的模型价格用于费用估算。
- **用户用量观察**：在 API 用户管理页按时间窗口（24h / 7d / 30d / 全部）查看每个用户请求数、Token、失败率、额度消耗进度、最近使用时间，以及 `5小时 / 每周 / 总用量` 剩余额度。
- **配置文件**：浏览器内编辑 `/config.yaml`（YAML 高亮 + 搜索），保存/重载。
- **日志**：增量拉取日志、自动刷新、搜索、隐藏管理端流量、清空日志；下载请求错误日志文件。
- **系统信息**：快捷链接 + 拉取 `/v1/models` 并分组展示（需要至少一个代理 API Key 才能查询模型）。

## 技术栈

- React 19 + TypeScript 5.9
- Vite 7（单文件构建）
- Zustand（状态管理）
- Axios（HTTP 客户端）
- react-router-dom v7（HashRouter）
- Chart.js（数据可视化）
- CodeMirror 6（YAML 编辑器）
- SCSS Modules（样式）
- i18next（国际化）

## 多语言支持

目前支持三种语言：

- 英文 (en)
- 简体中文 (zh-CN)
- 俄文 (ru)

界面语言会根据浏览器设置自动切换，也可在页面底部手动切换。

## 浏览器兼容性

- 构建目标：`ES2020`
- 支持 Chrome、Firefox、Safari、Edge 等现代浏览器
- 支持移动端响应式布局，可通过手机/平板访问

## 构建与发布说明

### gcphk 可用版快照

- 已新增 `deployments/gcphk/cpa-new/`，保存 2026-03-19 在 `gcphk` 上验证通过的 `cpa-new` 生产编排快照。
- 该目录只保留脱敏后的编排与说明，不包含生产密钥。


- 使用 Vite 输出 **单文件 HTML**（`dist/index.html`），资源全部内联（`vite-plugin-singlefile`）。
- 打 `vX.Y.Z` 标签会触发 `.github/workflows/release.yml`，发布 `dist/management.html`。
- 页脚显示的 UI 版本在构建期注入（优先使用环境变量 `VERSION`，否则使用 git tag / `package.json`）。

## 安全提示

- 管理密钥会存入浏览器 `localStorage`，并使用轻量混淆格式（`enc::v1::...`）避免明文；仍应视为敏感信息。
- 建议使用独立浏览器配置/设备进行管理；开启远程管理时请谨慎评估暴露面。

## 常见问题

- **无法连接 / 401**：确认 API 地址与管理密钥；远程访问可能需要服务端开启远程管理。
- **反复输错密钥**：服务端可能对远程 IP 进行临时封禁。
- **日志页面不显示**：需要在“基础设置”里开启“写入日志文件”，导航项才会出现。
- **功能提示不支持**：多为后端版本较旧或接口未启用/不存在（如：认证文件模型列表、排除模型、日志相关接口）。
- **OpenAI 提供商测试失败**：测试在浏览器侧执行，会受网络与 CORS 影响；这里失败不一定代表服务端不可用。
- **`/api/*` 返回 HTML 而不是 JSON**：请升级到包含旧路径兼容代理的 `cpamc_web` 版本（兼容 `/api/v0/management/*` 与 `/api/v1/*`），并重新构建容器。
- **API 用户额度总是回退到默认值**：`quotaLimit`、`limit-5h`、`limit-weekly`、`limit-total` 现在都支持填 `0` 表示不限制，Telegram `/api_add` 里传 `0` 也应保留为 `0`，不再回退成默认策略。
- **API 用户运行时限制/统计验证**：请参考 `docs/GCPHK_RUNTIME_TROUBLESHOOTING_CN.md`（gcphk 线上排查 + 本地容器复现实验 + 监控建议）和 `docs/API_USER_RUNTIME_POLICY_CN.md`（策略验证命令速查）。
- **数据库落地/迁移**：请参考 `docs/DB_MIGRATION_CN.md`（PostgreSQL 最小可用接入与切换步骤）。
- **运维操作与回滚**：请参考 `docs/OPERATIONS_CN.md`（gcphk 线上 drill、DB 优先切换、回滚与验证命令）。
- **当前生产拓扑与回滚说明**：请参考 `docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md`（sg / gcphk / gcptw 节点拓扑、当前 DB 放置、已验证流量路径与回滚步骤）。
- **`app.fansoar.com` 反代去重与回滚**：请参考 `docs/GCPHK_APP_FANSOAR_PROXY_ROLLBACK_CN.md`（1Panel OpenResty 容器内 reload、重复缓存头去重、反代回滚步骤）。
- **项目资料总览**：请参考 `docs/PROJECT_OVERVIEW_CN.md`（架构、二开重点、目录说明、阅读顺序）。

### gcphk 自定义部署快速核查（`/api` 兼容）

对于 `gcphk.fansoar.com:28082` 这类自定义部署，建议每次重建后执行以下检查：

```bash
BASE_URL="http://gcphk.fansoar.com:28082"
MANAGEMENT_KEY="<MANAGEMENT_KEY>"
CLIENT_API_KEY="<CLIENT_API_KEY>"

# 1) 前端容器健康接口（必须返回 JSON，不应回 index.html）
curl -sS -i "${BASE_URL}/api/health"

# 2) 管理接口旧路径兼容
curl -sS -i \
  -H "Authorization: Bearer ${MANAGEMENT_KEY}" \
  "${BASE_URL}/api/v0/management/config"

# 3) 运行时接口旧路径兼容
curl -sS -i \
  -H "Authorization: Bearer ${CLIENT_API_KEY}" \
  "${BASE_URL}/api/v1/models"
```

期望结果：

1. `/api/health` 返回 `200` 且为 JSON（含 `status: ok`）。
2. `/api/v0/management/config` 返回 JSON（密钥正确通常为 `200`，密钥错误/缺失通常为 `401`）。
3. `/api/v1/models` 返回模型列表或鉴权状态 JSON，而不是 HTML 页面。

### 反向代理注意事项

当 CPAM 放在 1Panel / OpenResty / Nginx 后面时，建议额外核对以下几点：

- upstream 端口必须与容器真实映射一致。`gcphk` 当前实际服务端口是 `28082`，不是 `18317`。
- `Authorization` 头要原样透传，且 `/v1/*` 与 `/api/v1/*` 的转发行为保持一致。
- 避免重复返回 `Content-Length`、`Content-Type` 这类响应头，否则部分 OpenResty/Nginx 配置会直接报 `502 Bad Gateway`。
- 每次修改反代后，至少做下面这组最小验收：

```bash
curl -sS -i "http://gcphk.fansoar.com:28082/api/health"
curl -sS -i -H "Authorization: Bearer ${CLIENT_API_KEY}" \
  "http://gcphk.fansoar.com:28082/v1/models"
curl -sS -i -H "Authorization: Bearer ${CLIENT_API_KEY}" \
  "http://gcphk.fansoar.com:28082/api/v1/models"
```

## tir 反代与防火墙收口（简版）

当前生产口径：

1. `tir` 的正式外部入口是 `https://tir.fansoar.com`
2. `gcphk` 作为唯一公网入口，回源到 `gcptw` 私网 `10.140.15.216:8788`
3. `gcptw:8788` 不再作为正式公网入口，外部直连应失败
4. `gcptw` 本机巡检仍使用 `http://127.0.0.1:8788/health`

最小验收命令：

```bash
curl -ksS https://tir.fansoar.com/health
curl -kI https://tir.fansoar.com/settings/vps
ssh gcphk 'curl -sS http://10.140.15.216:8788/health'
curl --max-time 5 -i http://gcptw.fansoar.com:8788/health
```

期望结果：

1. `tir.fansoar.com/health` 返回 `200`
2. `/settings/vps` 未登录时返回 `302` 到 `/login`
3. `gcphk -> gcptw` 私网访问 `8788` 返回 `200`
4. 外部直连 `gcptw:8788` 不返回 `200`

详细拓扑、持久化脚本与回滚步骤见 [docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md](docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md)。

## 数据库模式

- `docker-compose.yml` 已内置 `cpam-db`（PostgreSQL），初始化 SQL 位于 `docker/postgres/init/`。
- `cpamc-web` 支持以下环境变量：
  - `DATABASE_URL`（例如 `postgresql://cpamc:cpamc_dev_password@cpam-db:5432/cpamc`）
  - `API_USER_DB_ENABLED`（`true|false`）
  - `API_USER_DB_POLICY_SYNC`（`true|false`，将 `api-user-management` 策略从配置同步入库）
  - `API_USER_USAGE_SOURCES`（`db,backend,runtime`，用于额度检查的数据源优先级；建议生产以 DB 为先，backend 作为回退）
- 主要数据表：
  - `cpam_api_user_policies`（API 用户运行时策略）
  - `cpam_api_user_usage_events`（请求/Token/失败事件，支持 5h/7d/总量统计）
- 仓库保留 `runtime/` 目录结构用于本地开发，但默认忽略 `runtime/*.json` 这类运行时快照，避免把真实用量数据、测试记录或敏感键值误提交到 Git。
- 一次性历史导入脚本：
  - `scripts/migrate_runtime_usage_to_db.sh`
  - 用途：将 `runtime/api-user-usage.json` 里的旧事件补录到 PostgreSQL，便于统一做 `5h / 7d / 总量` 统计与限额。
  - 特性：默认 dry-run、支持批量写入、按事件内容幂等去重、保留毫秒级时间戳，兼容 runtime 事件缺少 `status_code/model` 的场景。
  - 示例：

```bash
# 先 dry-run 看会解析出多少事件
./scripts/migrate_runtime_usage_to_db.sh \
  --runtime-file runtime/api-user-usage.json \
  --db-container cpam-db

# 确认后再执行实际导入
./scripts/migrate_runtime_usage_to_db.sh \
  --runtime-file runtime/api-user-usage.json \
  --db-container cpam-db \
  --apply
```

- gcphk 线上验证结论：
  - API 用户模型白名单已验证生效。
  - `limit-5h` 在线实测已返回 `429 quota_exceeded`。
  - 已过期 API Key 在线实测已返回 `403 api_key_expired`。
  - runtime 历史事件已完成一次性补录，重复导入时可正确 `skipped`，不会持续累加脏数据。
  - 注意：`/v0/management/usage` 仍是后端原始 usage 口径，不等同于 DB 优先的运行时限额判断结果。

## 开发命令

```bash
npm run dev        # 启动开发服务器
npm run build      # tsc + Vite 构建
npm run preview    # 本地预览 dist
npm run lint       # ESLint（warnings 视为失败）
npm run format     # Prettier
npm run type-check # tsc --noEmit
```

## 贡献

欢迎提 Issue 与 PR。建议附上：

- 复现步骤（服务端版本 + UI 版本）
- UI 改动截图
- 验证记录（`npm run lint`、`npm run type-check`）

## 许可证

MIT
