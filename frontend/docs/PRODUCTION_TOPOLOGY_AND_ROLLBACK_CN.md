# CPAMC 当前生产拓扑与回滚说明

更新时间：2026-03-18

## 1. 当前生产拓扑

### 1.1 节点分工

1. `sg`（OCI，私网 IP `10.0.0.46`）
   - 运行原版 CPAM 聚合层
   - `cpam-codex`：`28080`
   - `cpam-qwen`：`28081`
   - 主要职责：聚合和分流上游 AI 模型
2. `gcphk`（GCP，私网 IP `10.170.0.22`，公网 IP `35.241.109.90`）
   - 运行我们改版的 CPAMC
   - 容器名：`cpma-codex`
   - 对外服务端口：`28082`
   - 主要职责：API key 管理、限额、有效期、模型白名单、反代入口
3. `gcptw`（GCP，私网 IP `10.140.15.216`，公网 IP `104.199.160.86`）
   - 运行 PostgreSQL
   - 容器名：`cpam-db-gcptw`
   - 端口：`5432`
   - 主要职责：存放 API 用户策略与运行时 usage 事件

### 1.2 当前流量路径

1. 客户端请求 `https://api.noone.pub`
2. `api.noone.pub` 反代到 `gcphk` 的 OpenResty
3. OpenResty 转发到 `http://127.0.0.1:28082`
4. `cpma-codex` 负责：
   - API key 校验
   - 有效期判断
   - 模型白名单过滤
   - 配额检查
   - usage 事件写库
5. `cpma-codex` 再回源到上游聚合层（当前主要是 `sg` 上原版 CPAM）

### 1.3 当前生产入口

1. CPAMC 源站：`http://gcphk.fansoar.com:28082`
2. 反代域名：`https://api.noone.pub`
3. 健康检查：`http://127.0.0.1:28082/api/health`

### 1.4 tir 反代入口与职责边界

截至 2026-03-18，`tir`（Team Invite Reminder）当前入口口径为：

1. 对外正式入口：`https://tir.fansoar.com`
2. `gcphk` OpenResty 回源：`http://10.140.15.216:8788`
3. `gcptw` 上的 `invite-reminder` 容器仍监听 `8788`，不改应用端口，避免扩大改动面
4. `gcphk` 反代保留以下头部透传：
   - `Host`
   - `X-Real-IP`
   - `X-Forwarded-For`
   - `X-Forwarded-Host`
   - `X-Forwarded-Proto`
   - `X-Forwarded-Port`

职责边界说明：

1. `tir` 负责注册脚本调度、TG 命令、VPS/CPAM 配置维护
2. `tir` 不承载 OpenAI 兼容运行时流量，也不负责 API 用户限额判断
3. `api.noone.pub` 与 `app.fansoar.com` 仍由 `gcphk` 上各自的反代与后端负责

## 2. 数据与数据库现状

### 2.1 当前数据库位置

数据库已经从 `gcphk` 本机迁移到 `gcptw`，当前 `gcphk` 的 `DATABASE_URL` 为：

```env
postgresql://cpamc:LD123321@10.140.15.216:5432/cpamc
```

### 2.2 当前已验证结果

截至 2026-03-18，已经验证：

1. `gcphk` 的运行配置已切到 `gcptw` 私网 IP `10.140.15.216`
2. `gcptw` 的 PostgreSQL 防火墙已收紧为只允许 `gcphk` 私网 IP `10.170.0.22` 访问 `5432`
3. 删除 `gcphk` 公网 IP 白名单后，`/v1/models` 与 `/v1/chat/completions` 仍正常返回 `200`
4. 这说明 `gcphk -> gcptw` 数据库连接已经依赖私网链路，而不是公网链路

### 2.3 当前 DB 防火墙口径

`gcptw` 上的 `DOCKER-USER` 规则当前应保持为：

```bash
-A DOCKER-USER -s 10.170.0.22/32 -p tcp -m tcp --dport 5432 -j ACCEPT
-A DOCKER-USER -p tcp -m tcp --dport 5432 -j DROP
```

持久化脚本：

```bash
/usr/local/sbin/cpam-db-firewall.sh
```

systemd 服务：

```bash
cpam-db-firewall.service
```

## 3. 当前已验证的业务结果

### 3.1 模型列表

2026-03-18 验证结果：

1. `http://127.0.0.1:28082/v1/models` 返回 `200`
2. `http://gcphk.fansoar.com:28082/v1/models` 返回 `200`
3. `https://api.noone.pub/v1/models` 返回 `200`
4. 有效 key 可见模型为：
   - `gpt-5.4`
   - `gpt-5.3-codex`

### 3.2 简单聊天请求

使用 `gpt-5.3-codex` 做最小请求：

```json
{
  "model": "gpt-5.3-codex",
  "messages": [
    {"role": "user", "content": "Reply with exactly: ok"}
  ],
  "max_tokens": 8
}
```

2026-03-18 验证结果：

1. 源站 `http://127.0.0.1:28082/v1/chat/completions` 返回 `200`
2. 反代 `https://api.noone.pub/v1/chat/completions` 返回 `200`
3. 返回内容为 `ok`

### 3.4 sg 上游 TLS 现状

2026-03-18 进一步核查 `gcphk -> sg` 链路后，确认：

1. `gcphk` 当前生产配置中的上游地址为：
   - `https://sg.fansoar.com:28080/v1`
   - `https://sg.fansoar.com:28081/v1`
2. `gcphk` 本机直连 `sg` 的 `/v1/models` 返回正常
3. `gcphk` 源站 `http://127.0.0.1:28082/v1/chat/completions` 返回正常
4. 上述正常请求不会在 `sg` 上产生新的 TLS 握手错误

注意：

1. `sg` 上两个原版 CPAM 都开启了 TLS
2. 如果误用 `http://sg.fansoar.com:28080` 或 `http://sg.fansoar.com:28081`，`sg` 日志会出现：
   - `client sent an HTTP request to an HTTPS server`
3. 该类日志本身不能直接判定为生产主链路故障，需要结合当时请求来源和业务验证结果一起判断

当前结论：

1. `gcphk -> sg` 主业务链路当前仍走 HTTPS
2. 已观测到的少量 TLS 握手错误，更像历史残留探测、手工测试或误打明文 HTTP，而不是当前主路径持续协议错配

### 3.5 sg 原版 CPAM 并发强化

2026-03-18 已对 `sg` 上两个原版 CPAM 实例做一轮低风险并发强化。

已生效项：

1. `cpam-codex` 与 `cpam-qwen` 的 `request-retry` 已从 `3` 调整为 `2`
2. 两个容器已通过 `docker update` 生效以下资源参数：
   - `cpu_shares=2048`
   - `mem_reservation=256m`
   - `pids_limit=512`
3. 上述资源参数同时已写回 1Panel 的 compose 文件，后续重建容器时会保持一致

已验证结果：

1. 两个容器重启后均正常启动
2. `https://sg.fansoar.com:28080/v1/models` 并发 `40`、并发度 `10`，结果 `40/40` 成功
3. `https://sg.fansoar.com:28081/v1/models` 并发 `40`、并发度 `10`，结果 `40/40` 成功
4. `https://sg.fansoar.com:28080/v1/chat/completions` 共 `6` 次、并发度 `3`，结果 `6/6` 成功
5. 本轮 chat 小压测耗时约从 `8s` 降到 `6s`

说明：

1. Docker `json-file` 日志轮转参数也已写入 1Panel compose 文件
2. 由于本轮没有通过 compose 重新创建容器，所以 `log_opts` 会在下一次按 compose 重建时正式生效
3. 本轮优先保证线上低风险，不额外增加第二次短暂停机

### 3.6 sg 重建与公网收口

2026-03-18 已继续完成以下动作：

1. 按 1Panel compose 依次重建：
   - `cpam-qwen`
   - `cpam-codex`
2. 重建后确认 Docker 日志轮转配置已正式生效：
   - `max-size=10m`
   - `max-file=3`
3. 在 `sg` 上新增仅允许 `gcphk` 公网 IP 访问 `28080/28081` 的防火墙规则
4. 规则持久化文件：
   - `/usr/local/sbin/sg-cpam-firewall.sh`
   - `sg-cpam-firewall.service`

当前 `DOCKER-USER` 口径：

```bash
-A DOCKER-USER -s 35.241.109.90/32 -p tcp -m multiport --dports 28080,28081 -j ACCEPT
-A DOCKER-USER -p tcp -m multiport --dports 28080,28081 -j DROP
```

验证结果：

1. `gcphk -> sg` 直连 `28080/28081` 正常
2. `gcphk -> https://api.noone.pub/v1/models` 正常
3. `sg` 本机 `https://127.0.0.1:28080/v1/models` 正常
4. 非白名单外部来源直连 `https://sg.fansoar.com:28080/v1/models` 超时，说明公网直打已被拦截

说明：

1. 这一步减少了公网探测和误打流量对 `sg` 原版 CPAM 的影响
2. 当前 `sg` 仍通过公网为 `gcphk` 提供上游服务，但暴露面已经明显收紧

### 3.7 tir 反代与防火墙收口

2026-03-18 已核查并确认以下状态在线生效：

1. `gcphk` 上 `tir.fansoar.com` 站点反代已改为走 `gcptw` 私网 IP：

```nginx
location ^~ / {
    proxy_pass http://10.140.15.216:8788;
}
```

2. `gcphk -> http://10.140.15.216:8788/health` 返回 `200`
3. `https://tir.fansoar.com/health` 返回 `200`
4. `https://tir.fansoar.com/settings/vps` 未登录时返回 `302` 到 `/login?next=/settings/vps`
5. `gcptw` 本机 `http://127.0.0.1:8788/health` 返回 `200`
6. 外部来源直连 `http://gcptw.fansoar.com:8788/health` 不返回 `200`，说明公网直打已被阻断

当前 `gcptw` 的 `DOCKER-USER` 规则口径：

```bash
-A DOCKER-USER -s 10.170.0.22/32 -p tcp -m tcp --dport 8788 -j ACCEPT
-A DOCKER-USER -p tcp -m tcp --dport 8788 -j DROP
```

持久化脚本与服务：

```bash
/usr/local/sbin/tir-web-firewall.sh
tir-web-firewall.service
```

补充说明：

1. 当前 `tir` 运行时配置中未观察到旧的 `gcptw:8788` 自身外部入口字段，主要保存的是 CPAM/Grok/SSH 相关地址
2. 对 `tir` 的健康检查与验收，优先使用 `GET /health` 或 `GET /settings/vps`，不要只依赖 `HEAD`
3. 同期回归验证显示：
   - `https://app.fansoar.com/cpam-codex/v0/management/config` 返回 `401 missing management key`
   - `https://app.fansoar.com/cpam-qwen/v0/management/config` 返回 `401 missing management key`
   - `https://api.noone.pub/v1/models` 在无效 key 下返回 `401 Invalid API key`
4. 上述 `401` 说明路由已正常到达后端，未被这次 `tir` 收口误伤

### 3.3 usage 写库

2026-03-18 对 key `sk-HzpHq7uVgL3qe0jcq80uXipg` 验证：

1. 最小 chat 请求成功后，`cpam_api_user_usage_events` 新增事件
2. 最近事件中可见：
   - `status_code=200`
   - `failed=false`
   - `model=gpt-5.3-codex`
   - `tokens` 有增长
3. 当前观察到 `/v1/chat/completions` 会写入 usage 事件
4. 当前观察到 `/v1/models` 不会写入 `cpam_api_user_usage_events`

说明：

1. 如果后续“请求数”需要把 `/v1/models` 也计入，需要单独明确产品口径并改实现
2. 目前 DB 中的 `requests/tokens` 更接近“实际模型调用事件”而不是“所有 HTTP 请求”

## 4. 快速巡检命令

### 4.1 gcphk

```bash
ssh gcphk
cd /home/gcp/cpam-gcphk

docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
docker logs --tail 100 cpma-codex
curl -sS http://127.0.0.1:28082/api/health
grep '^DATABASE_URL=' .env
docker compose -p cpamgcphk config | sed -n '1,220p'
```

### 4.2 gcptw

```bash
ssh gcptw

docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
docker exec cpam-db-gcptw psql -U cpamc -d cpamc -c '\dt cpam_*'
sudo /sbin/iptables -S DOCKER-USER
sudo systemctl status cpam-db-firewall.service
curl -sS http://127.0.0.1:8788/health
sudo systemctl status tir-web-firewall.service
```

### 4.3 业务验证

```bash
API_KEY='<VALID_API_KEY>'

curl -sS http://gcphk.fansoar.com:28082/v1/models \
  -H "Authorization: Bearer ${API_KEY}"

curl -ksS https://api.noone.pub/v1/models \
  -H "Authorization: Bearer ${API_KEY}"

curl -sS http://gcphk.fansoar.com:28082/v1/chat/completions \
  -H "Authorization: Bearer ${API_KEY}" \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-5.3-codex","messages":[{"role":"user","content":"Reply with exactly: ok"}],"max_tokens":8}'

# tir 正式入口
curl -ksS https://tir.fansoar.com/health
curl -kI https://tir.fansoar.com/settings/vps

# gcphk -> gcptw 内网回源
ssh gcphk 'curl -sS http://10.140.15.216:8788/health'

# 外部来源不应再能直连 gcptw:8788
curl --max-time 5 -i http://gcptw.fansoar.com:8788/health
```

## 5. 轻量压测口径

2026-03-18 已做一轮低风险、贴近真实业务的混合验证：

1. 场景：带鉴权
2. 请求组合：
   - `8` 次 `/v1/models`
   - `2` 次 `/v1/chat/completions`
3. 并发：`4`
4. 分别验证：
   - `http://127.0.0.1:28082`
   - `https://api.noone.pub`

结果摘要：

1. 源站：
   - `10/10` 成功
   - `models 8/8`
   - `chat 2/2`
   - 平均耗时约 `0.614s`
   - 最大耗时约 `4.748s`
2. 反代：
   - `10/10` 成功
   - `models 8/8`
   - `chat 2/2`
   - 平均耗时约 `1.118s`
   - 最大耗时约 `5.812s`

结论：

1. 当前源站和反代链路均可稳定处理小并发混合流量
2. 反代链路相较源站有额外网络开销，但目前不构成错误或超时

### 5.1 2026-03-18 sg 强化后的全链路回归

本轮在完成 `sg` 并发强化、compose 重建与公网收口后，再次做了贴近真实业务的全链路混合验证。

压测入口：

1. `http://127.0.0.1:28082`
2. `https://api.noone.pub`

请求组合：

1. `12` 次 `/v1/models`
2. `4` 次 `/v1/chat/completions`
3. 并发：`4`

结果摘要：

1. 源站：
   - `models 12/12`
   - `chat 4/4`
   - `models avg 0.007s`
   - `chat avg 1.272s`
   - `chat max 1.620s`
2. 反代：
   - `models 12/12`
   - `chat 4/4`
   - `models avg 0.033s ~ 0.047s`
   - `chat avg 1.717s ~ 1.759s`
   - `chat max 3.541s ~ 3.910s`

观察：

1. 本轮回归中 `source/public` 两条链路均为 `100%` 成功
2. 外部反代链路仍主要多出网络与反代耗时，但没有出现 `5xx` 放大
3. `sg` 上两个原版 CPAM 在压测期间 CPU 与内存占用都较低，未见资源顶满迹象

## 6. 回滚说明

### 6.1 触发条件

出现以下任一情况，可考虑回滚：

1. `cpma-codex` 健康检查持续失败
2. `/v1/models` 或 `/v1/chat/completions` 出现持续 `5xx`
3. `gcphk -> gcptw` 私网 DB 连接不稳定
4. usage 事件写库明显丢失或延迟异常

### 6.2 最小回滚路径

优先回滚 `gcphk` 的数据库连接，不先动业务配置：

1. 备份当前 `.env`
2. 将 `DATABASE_URL` 改回上一稳定值
3. 重启 `cpamc_web`
4. 验证健康接口和业务请求

示例：

```bash
ssh gcphk
cd /home/gcp/cpam-gcphk

cp .env .env.rollback.$(date -u +%Y%m%dT%H%M%SZ)

# 改回上一稳定 DB 地址后重建
docker compose -p cpamgcphk up -d --build cpamc_web

curl -sS http://127.0.0.1:28082/api/health
```

### 6.3 回滚到 gcphk 本机 DB

仅当远端 DB 整体不可用时再考虑：

1. 恢复 `DATABASE_URL` 为本机 DB
2. 启动本机 PostgreSQL 容器
3. 确认 compose 依赖和容器健康
4. 再验证 `models + chat + usage`

说明：

1. 当前 `gcphk` 本机 DB 容器曾被停掉以节省资源
2. 回切前应确认卷数据和备份仍然完整

### 6.4 防火墙回滚

如果私网链路异常、但确认需要临时恢复公网连通：

1. 临时把 `gcphk` 公网 IP 重新加回 `gcptw` 的 `5432` 白名单
2. 恢复业务后，再继续排查私网链路问题

### 6.5 tir 反代与防火墙收口回滚

若 `tir.fansoar.com` 不可用，按以下顺序回滚：

1. 在 `gcphk` 备份并恢复 `tir.fansoar.com` 对应反代配置
2. 重新加载 OpenResty，并先验证：
   - `GET https://tir.fansoar.com/health`
   - `GET https://tir.fansoar.com/settings/vps`
3. 若确认问题来自 `gcptw` 的 `8788` 收口，再临时放宽 `DOCKER-USER` 规则
4. 待业务恢复后，重新按“仅允许 `gcphk` 私网 IP + 本机巡检”的目标收口

最小回滚检查点：

1. `gcphk` 上游回源目标是否正确
2. `gcptw` 上 `tir-web-firewall.service` 是否仍为 `enabled`
3. `gcptw` 本机 `curl http://127.0.0.1:8788/health` 是否正常
4. 回滚后必须用 `GET` 验证，不要只看 `HEAD`

## 7. 已知限制与后续建议

1. `sg` 与 `gcphk/gcptw` 分属不同云厂商，不能直接使用同一片原生内网
2. 如果后续要让 `gcphk -> sg` 也走“私网式链路”，建议单独建设 `Tailscale` 或 `WireGuard`
3. `gcphk` 磁盘空间仍然偏紧，后续应持续清理日志与无用镜像
4. 若并发继续增加，建议下一步重点观察：
   - OpenResty 连接数
   - PostgreSQL 活跃连接数
   - `cpma-codex` CPU / 内存
5. 若未来需要更强审计与报表能力，可继续把更多管理视图直接改成 DB-first
