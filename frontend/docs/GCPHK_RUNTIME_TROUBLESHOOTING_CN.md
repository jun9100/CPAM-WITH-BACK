# gcphk 额度/统计/有效期排查与本地复现实验（交付文档）

更新时间：2026-03-17  
适用范围：CPAMC 自研分支（含 API 用户运行时策略）

## 1. 文档目标

用于交付与运维排查以下问题：

1. API 用户运行时策略在 `/v1/*` 是否生效（`enabled` / `expires-at` / `limit-5h` / `limit-weekly` / `limit-total` / `quota-limit`）。
2. API 用户统计是否按 **client api key** 聚合并更新（请求、Token、额度消耗、失败率、最近使用）。
3. 如何用 gcphk 的配置在本地容器复现实验。
4. 当前实现的已知限制与建议监控项。

## 2. 安全约束（必须遵守）

1. 不在命令历史、截图、文档中写入真实管理密钥或真实 API key。
2. 所有命令使用占位符：`<MANAGEMENT_KEY>`、`<CLIENT_API_KEY>`。
3. 导出日志/配置前先脱敏：`api-keys`、`management`、各 provider key、Telegram token。

## 3. gcphk 线上排查步骤

### 3.1 连接与容器状态

```bash
ssh gcphk
cd /home/gcp/cpam-gcphk

docker compose ps
docker compose logs --tail=120 cpamc_web
docker compose logs --tail=120 cli_proxy_api_cpam
```

期望：

1. `cpamc_web`、`cli_proxy_api_cpam` 均为 `Up`。
2. `cpamc_web` 启动日志中可看到已加载策略配置与 usage store 路径。
3. 无持续性报错（如 config 解析失败、usage store 写入失败）。

### 3.2 配置核对（策略源）

```bash
cd /home/gcp/cpam-gcphk
grep -n "api-user-management" -n config.yaml
grep -n "api-key\\|enabled\\|expires-at\\|quota-limit\\|limit-5h\\|limit-weekly\\|limit-total\\|quota-metric" config.yaml
```

重点检查目标用户是否具备：

1. `enabled`（布尔值）
2. `expires-at`（可解析时间）
3. `quota-metric`（`tokens` 或 `requests`）
4. `limit-5h`、`limit-weekly`、`limit-total`、`quota-limit`（正整数或 0）

### 3.3 运行时策略验证（/v1）

变量准备（仅示例）：

```bash
BASE_URL="http://gcphk.fansoar.com:18317"
CLIENT_API_KEY="<CLIENT_API_KEY>"
```

1. 启用/禁用校验：

```bash
curl -sS -i -H "Authorization: Bearer ${CLIENT_API_KEY}" "${BASE_URL}/v1/models"
```

`enabled=false` 时应返回 `403`（`api_key_disabled`）。

2. 有效期校验：

将目标用户 `expires-at` 暂时改为过去时间后重试上面命令，期望 `403`（`api_key_expired`）。

3. 额度限制校验：

先将测试用户某个限制降到极小值（如 `limit-5h: 1`），再连续请求：

```bash
curl -sS -i \
  -H "Authorization: Bearer ${CLIENT_API_KEY}" \
  -H "Content-Type: application/json" \
  "${BASE_URL}/v1/chat/completions" \
  -d '{"model":"<ALLOWED_MODEL>","messages":[{"role":"user","content":"ping"}],"max_tokens":16}'
```

达到阈值后应返回 `429`（`quota_exceeded`），并带 `limit_key` 字段。

### 3.4 统计聚合校验（按 client api key）

管理接口验证：

```bash
MANAGEMENT_KEY="<MANAGEMENT_KEY>"
curl -sS \
  -H "Authorization: Bearer ${MANAGEMENT_KEY}" \
  "${BASE_URL}/v0/management/usage" | jq '.usage.apis | keys'
```

页面验证（API 用户管理页）：

1. 目标用户的请求数递增。
2. Token 数与额度消耗变化。
3. 失败率可在制造一次失败请求后变化。
4. 最近使用时间更新到最近请求。

如果 `jq` 不可用，可先保存 JSON 再用 `grep`/`less` 查看。

### 3.5 `/api` 兼容代理与健康检查（本次修复重点）

背景：`gcphk` 自定义容器中，若前端或脚本请求了 `/api/*`，但容器只代理 `/v0/management` 与 `/v1`，会出现“接口返回 `index.html`、页面提示无法连接”。

修复后兼容行为：

1. `/api/v0/management/*` 自动改写到 `/v0/management/*`
2. `/api/v1/*` 自动改写到 `/v1/*`
3. `/api/health` 返回 JSON 健康状态，便于巡检

线上核查命令：

```bash
BASE_URL="http://gcphk.fansoar.com:18317"
MANAGEMENT_KEY="<MANAGEMENT_KEY>"
CLIENT_API_KEY="<CLIENT_API_KEY>"

# A. /api/health 应返回 JSON，不应返回 HTML
curl -sS -i "${BASE_URL}/api/health"

# B. 管理接口兼容路径
curl -sS -i \
  -H "Authorization: Bearer ${MANAGEMENT_KEY}" \
  "${BASE_URL}/api/v0/management/config"

# C. 运行时接口兼容路径
curl -sS -i \
  -H "Authorization: Bearer ${CLIENT_API_KEY}" \
  "${BASE_URL}/api/v1/models"
```

判定标准：

1. A 返回 `200` 且 `Content-Type` 为 JSON（响应包含 `status: ok`）。
2. B 不应返回 HTML；应返回 JSON（`200` 或 `401` 均说明路由命中后端）。
3. C 不应返回 HTML；应返回模型列表 JSON 或鉴权相关状态码。

若仍返回 HTML：

1. 检查是否真的重建了 `cpamc_web`：`docker compose -p cpamgcphk up -d --build cpamc_web`
2. 重新看容器日志，确认启动信息包含 legacy `/api` 兼容提示。
3. 清理浏览器缓存后再测，避免误判为前端静态缓存。

### 3.6 `app.fansoar.com/management.html` 转圈但管理接口未发出

现象特征：

1. 浏览器页面一直转圈或白屏。
2. OpenResty / 应用日志里只有 `GET /management.html`，看不到后续 `/v0/management/*` 请求。
3. 手动 `curl` 同一个管理接口时，带管理 key 仍可返回 `200`。

这类问题通常不是后端挂掉，而是浏览器复用了旧的单文件前端页面。由于 `management.html` 内联了脚本和样式，一旦缓存了旧页面，前端初始化可能在真正发出管理接口请求之前就卡住。

推荐判定方法：

```bash
# 1) 服务端自身是否正常
curl -sS http://127.0.0.1:28084/api/health

# 2) 管理接口不带 key 时应命中后端并返回 401，而不是 404/HTML
curl -i -sS http://127.0.0.1:28084/v0/management/config | sed -n '1,20p'

# 3) 反代侧看是否只有 management.html，没有后续 /v0/management/*
sudo tail -n 120 /opt/1panel/www/sites/app.fansoar.com/log/access.log
```

当前修复策略：

1. 在 `gcphk` 的 OpenResty 反代上，对 `management.html`、`/v0/management/*`、`/api/v0/management/*` 添加强 `no-store` 头。
2. 在 `cpamc-web` 自身的 `docker/server.mjs` 中也对管理页和管理接口返回：
   - `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0`
   - `Pragma: no-cache`
   - `Expires: 0`
   - `Surrogate-Control: no-store`
   - `X-CPAMC-Web-Revision`
   - `X-CPAMC-Web-Build-Time`
3. 避免以后更换反代或直连 `28084` 时丢失这层防护。

2026-03-19 补充修复：

1. `cpamc-web` 现在会为管理页、`/api/health`、管理接口统一返回：
   - `X-CPAMC-Web-Revision`
   - `X-CPAMC-Web-Build-Time`
2. 这两个头用于区分“当前看到的是哪一版 CPAMC Web 容器”，避免把后端的：
   - `x-cpa-version`
   - `x-cpa-commit`
   误认为前端页面版本。
3. `app.fansoar.com` 的反代层已去掉对 `/management.html`、`/v0/management/*`、`/api/v0/management/*` 的重复缓存头注入，改为由 `cpamc-web` 主控缓存策略；这样响应头更干净，也更容易判断缓存链路。
4. 注意：`/` 的 302 跳转仍保留在反代层，并继续返回强 `no-store`，避免浏览器缓存跳转页。

修复后验收：

```bash
curl -k -I -s https://app.fansoar.com/management.html | sed -n '1,20p'
curl -k -I -s https://app.fansoar.com/ | sed -n '1,20p'
curl -k -s https://app.fansoar.com/v0/management/config \
  -H "Authorization: Bearer <MANAGEMENT_KEY>" | head -c 120
```

期望：

1. `management.html` 和 `/` 的响应头包含强 `no-store`。
2. `management.html`、`/api/health`、管理接口都能看到相同的 `X-CPAMC-Web-Revision`，用于确认浏览器/反代是否还停留在旧版本。
3. 管理接口带 key 返回 JSON。
4. 若仍偶发卡住，先强刷浏览器再观察 access log 是否已经出现 `/v0/management/*`。

进一步核查命令：

```bash
# A. 反代域名只应看到一组 no-store 头
curl -k -sSI https://app.fansoar.com/management.html | sed -n '1,20p'

# B. 直连容器端口应与反代看到同一组 Web 版本头
ssh gcphk 'curl -sSI http://127.0.0.1:28084/management.html | sed -n "1,20p"'

# C. 健康检查头也应一致
ssh gcphk 'curl -sSI http://127.0.0.1:28084/api/health | sed -n "1,20p"'
```

判定标准：

1. `https://app.fansoar.com/management.html` 不应再出现重复两组 `cache-control / pragma / expires / surrogate-control`。
2. 域名侧与 `28084` 侧的 `X-CPAMC-Web-Revision`、`X-CPAMC-Web-Build-Time` 应一致。
3. 若域名侧仍出现旧头而 `28084` 已更新，优先检查 1Panel OpenResty 是否真的在容器内 reload，而不是只改了宿主机文件。

### 3.7 `app.fansoar.com` 反代去重后如何 reload

`gcphk` 上的 OpenResty 由 1Panel 容器承载，不能只在宿主机上执行 `openresty -s reload`。

推荐流程：

```bash
# 1. 修改站点代理文件
ssh gcphk 'sudo sed -n "1,220p" /opt/1panel/www/sites/app.fansoar.com/proxy/root.conf'

# 2. 在 1Panel OpenResty 容器内做语法检查并 reload
ssh gcphk 'docker exec 1Panel-openresty-YRWc openresty -t'
ssh gcphk 'docker exec 1Panel-openresty-YRWc openresty -s reload'

# 3. 立刻复核域名响应头
curl -k -sSI https://app.fansoar.com/management.html | sed -n "1,20p"
```

注意：

1. 宿主机 `/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf` 是站点配置源文件。
2. 真正加载配置的是容器 `1Panel-openresty-YRWc`。
3. 如果只改文件、不在容器内 reload，外部响应头可能保持旧状态。

## 4. 本地容器复现实验（使用 gcphk 数据）

### 4.1 拉取配置并隔离测试目录

```bash
cd /Volumes/Data/vscode/CPAM
mkdir -p .tmp-gcphk-localtest

scp gcphk:/home/gcp/cpam-gcphk/config.yaml .tmp-gcphk-localtest/config.yaml
cp docker-compose.yml .tmp-gcphk-localtest/docker-compose.yml
```

建议在 `.tmp-gcphk-localtest/config.yaml` 使用测试 key 并临时缩小限额，避免影响线上用户策略。

### 4.2 启动本地容器

```bash
cd /Volumes/Data/vscode/CPAM
docker compose down
docker compose up -d --build
docker compose logs --tail=120 cpamc-web
```

默认访问：`http://127.0.0.1:8317`

### 4.3 本地验证矩阵

按下列顺序执行：

1. `enabled=false` -> 403
2. `expires-at` 过去时间 -> 403
3. 模型不在 `available-models` -> 403
4. 触发 `limit-5h` -> 429
5. 触发 `limit-weekly` -> 429
6. 触发 `limit-total` -> 429
7. 触发 `quota-limit` -> 429
8. API 用户页面统计项是否同步变化

## 5. 常见故障定位

1. 配置改了但不生效：
   - 检查 `cpamc_web` 是否读到正确的 `API_USER_CONFIG_PATH` 挂载。
   - 检查策略缓存窗口（默认毫秒级缓存），等待缓存刷新或重启容器复测。
2. 统计为 0：
   - 先确认请求确实经过 `cpamc_web`（不是绕过代理直连后端）。
   - 检查 `/v0/management/usage` 是否已有该 key 数据。
3. 限额不触发：
   - 检查 `quota-metric` 与当前观察指标是否一致（`tokens` vs `requests`）。
   - 先把测试阈值降到极小值确认拦截路径是否打通。

## 6. 已知限制

1. 运行时限额计量依赖 `cpamc_web` 本地 usage 事件存储；容器实例间不自动共享。
2. 若部署为多副本且无共享存储，`5h/7d/total` 统计会出现实例间偏差。
3. `api-user-management` 是自定义段，非上游后端原生 enforcement 语义；需保持 `cpamc_web` 在请求路径上。
4. 某些上游/请求模式下返回体不含完整 usage 字段时，token 计量精度可能受限（建议同时监控请求量维度）。

## 7. 建议监控项（最小集）

1. `403 api_key_disabled` 计数与趋势
2. `403 api_key_expired` 计数与趋势
3. `429 quota_exceeded` 按 `limit_key` 分组趋势
4. `cpamc_web` 日志中的策略加载失败次数
5. usage store 读写失败次数、文件大小增长、磁盘余量
6. API 用户失败率异常升高（按 key）
7. 近 24 小时无使用但业务声称在调用的 key（用于排查绕过代理）

## 8. 交付建议

1. 先在本地复现实验通过后再上线 gcphk。
2. 线上先灰度 1-2 个测试 key（小限额）观察 `403/429` 行为。
3. 稳定后恢复正式限额，并把关键监控项接入告警。
