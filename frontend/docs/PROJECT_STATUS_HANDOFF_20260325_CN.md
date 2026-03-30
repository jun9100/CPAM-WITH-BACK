# CPAM / CLIProxyAPI 项目交接与状态说明

更新时间：2026-03-25

## 1. 文档目的

这份文档用于给后续维护者一个统一口径，覆盖：

1. 当前项目涉及的前后端仓库、分支和职责边界
2. 生产/准生产拓扑与核心约束
3. 这轮排障和修复的过程逻辑
4. 各问题的当前状态：已修复、已推送、待部署、待验证
5. `gcphk` 后续更新时的安全基线与回滚点

## 2. 涉及仓库与当前基线

### 2.1 前端 / 控制面仓库

- 本地路径：`/Volumes/Data/vscode/CPAM`
- 当前分支：`publish-main-20260324`
- 当前已提交基线：`5b0babf942280893101da30f4cb96ea647b2e72b`
- 当前状态：工作区仍有未提交改动，主要集中在：
  - `/v1/responses` WebSocket 代理与策略守卫
  - API 用户有效期默认值调整
  - 使用统计展示补强
  - Docker 打包与集成测试补充

### 2.2 后端 / Runtime 仓库

- 本地路径：`/Volumes/Data/vscode/CLIProxyAPI-fork`
- 当前分支：`cpam-core-codex-ws-failover`
- 当前已提交基线：`3de5922050e49289683aeb3f11b865e636d2cb7b`
- 已推送远端：
  - `git@github.com:jun9100/CLIProxyAPI-New.git`
- 本次后端关键提交：
  - `3de59220 Fix responses SSE passthrough for HTTP relays`

## 3. 当前确认的系统职责边界

### 3.1 对外入口

- 管理面默认域名：`app.fansoar.com`
- API 默认域名：`api.norun.top`
- 客户端口径：客户端只应连接 `gcphk` 提供的入口，不应直连 `sg`

### 3.2 节点分工

1. `gcphk`
   - 当前唯一对外控制面和 API 入口
   - 负责 API 用户管理、限额、有效期、模型白名单、使用统计
   - 负责把客户端请求转发到上游 provider
   - 任何公共流量都不应绕过这里的策略层

2. `sg`
   - 当前主上游 provider 池
   - 主要承载原始 AI 账号池和上游模型访问
   - 不应暴露为客户直接接入点

3. `jp / kor`
   - 后续可作为次级 provider 池
   - 目标是与 `sg` 一样，只承担上游资源角色

4. `gcptw`
   - 负责 TIR 相关联动
   - 主要承载注册脚本管理、TG 命令管理、数据面板等
   - 不作为 API 用户策略控制点

## 4. 不可打破的核心约束

1. API 用户管理不能被绕开
   - 任何 public runtime path 都必须经过 `gcphk` 的 API 用户策略层
   - 不能为了打通 WebSocket，直接把流量反代到上游而跳过策略检查

2. WebSocket 与 HTTP 都必须纳入同一套策略
   - 包括启用状态、有效期、模型白名单、额度限制、使用统计

3. 所有远端更新必须先备份
   - compose
   - 当前镜像 tag / digest
   - 关键配置和容器 inspect 信息

4. 所有高风险改动先本地验证，再更新 `gcphk`

5. 不依赖修改用户本地 Codex 配置来掩盖服务端问题
   - 用户本地配置只能作为临时排障手段，不应作为正式修复

## 5. 过程逻辑与架构演进

这轮工作的核心不是单点修 bug，而是逐步确认“策略层、转发层、上游层”各自的问题边界。

### 5.1 第一层判断：不能为了 WebSocket 直接绕过 `gcphk`

曾经考虑过“让 WebSocket 直接穿透到上游”这种做法，但这会带来两个不可接受的问题：

1. API 用户管理可能被绕开
2. 使用统计、限额与模型白名单无法在公共入口一致执行

因此结论很明确：

- `gcphk` 必须继续作为唯一公共入口和策略控制点
- WebSocket 也必须在策略层内被理解和处理，而不是盲转发

### 5.2 第二层判断：只修前端反代不够，后端兼容层也要修

在 `Responses` 协议上，问题并不只在 Nginx/OpenResty 或 `cpamc-web`：

1. `gcphk` 的中继层需要正确处理 `/v1/responses`
2. 后端兼容层也必须正确透传标准 SSE / Responses 事件流
3. 若服务端对 `Responses + tool calls + continuation` 的兼容不完整，客户端即使切到 HTTP 模式也会出错

因此最终拆分为两条修复线：

1. `CPAM` 负责公共入口、策略守卫、管理面与 WebSocket 代理
2. `CLIProxyAPI-New` 负责后端 Responses / SSE / continuation 兼容

### 5.3 第三层判断：`sg` 是上游池，`gcphk` 是控制面

当前已确认的方向不是“让用户直接连 `sg`”，而是：

1. `sg / jp / kor` 作为 provider 池
2. `gcphk` 作为唯一用户入口和策略控制面
3. 所有 API key 权限、限额、用量和后续 TIR 联动，都以 `gcphk` 为准

## 6. 关键问题、原因判断与修复状态

### 6.1 管理页登录后跳回首页 / `missing management key` / “未检测到变更”

这是历史上反复出现的故障，当前归因应按“多因素叠加”理解，而不是单一原因：

1. 单文件挂载导致配置文件替换后 inode 脱钩
   - 前端保存配置时，如果宿主机文件和容器内绑定方式不稳，后续读到的配置可能不是同一个对象
   - 这会表现为：
     - 配置已写但运行时未感知
     - 页面提示“未检测到变更”

2. 管理页缓存污染
   - `management.html` 和管理接口若被浏览器/反代缓存，前端可能还在跑旧版本脚本
   - 典型表现：
     - 登录后跳回首页
     - 页面转圈
     - access log 里几乎只有 `management.html`，没有真正的管理 API 请求

3. 管理鉴权头与公共 API 入口混用
   - 管理接口和 runtime 接口是不同职责
   - 如果域名、反代路径、鉴权头混杂，前端会出现“看起来已登录，实际管理接口未授权”

当前处理结论：

1. 后续统一采用目录挂载，不再用单文件挂载
2. 管理页和管理接口必须强制 `no-store`
3. 前后端版本要成套更新，避免一边更新一边复用旧静态页
4. 不要把管理面错误地挂到 API 域名路径下长期使用

当前状态：

- 这条问题链已有多轮缓解和加固
- 但只要部署方式再回到“单文件挂载 + 缓存未清 + 版本不对齐”，仍可能复发
- 因此它的真正“杜绝方式”是部署规范收口，而不是单次热修

### 6.2 API 用户限额 `0 -> 1 -> 0` 后出现“降智”

现象定义：

1. 新建用户时所有限额为 `0`，HTTP/WS 正常
2. 某个限额改为 `1` 后，触发真实 `429 quota_exceeded`
3. 再把限额改回 `0` 后，429 消失，但请求进入“答非所问/降智”状态
4. 观测信号通常包括：
   - 请求明细出现 `K:...`
   - `auth_index=0`
   - 输入/输出/思考/缓存 token 统计为 `0`

高置信度判断：

1. 这类问题发生在中继/控制层，而不是 `sg` 原始上游本身
2. 直接使用 `sg` 时正常，说明问题不在根账号池
3. 触发限额后，`gcphk` 侧存在策略快照、运行时状态或请求复用状态未被及时清理的风险

当前修复线：

1. `CPAM` 已提交基线 `5b0babf`
   - 目标是稳定 API 用户运行时限额和策略重载
2. 本地未提交改动中继续加强：
   - 配置外部变更后的即时重载
   - 默认无限额值归一化
   - 使用统计口径对齐

当前状态：

- 该问题的修复思路已落在 `CPAM` 这一侧
- 不能再把它归咎为 `previous_response_id`
- 真正方向是“在 API 用户从受限恢复时，立即清理或重建污染状态”
- 这条链路仍需以 `gcphk` 实际 key 做回归确认，不能仅凭本地代码变化宣布完全关闭

### 6.3 关闭 WebSocket 后，Codex 走 HTTP 仍然失败

已确认这不是单纯的前端反代问题，而是后端对 `Responses` HTTP SSE 的透传不标准。

问题表现：

1. `supports_websockets=false` 后，Codex 改走 HTTP Responses
2. 但中继返回的 SSE 事件边界不完整，导致客户端无法正确消费事件流
3. 进一步表现为：
   - `stream disconnected before completion`
   - 工具调用链中断
   - 兼容层看起来“HTTP 通了”，实际上 Responses 协议已损坏

已完成修复：

- 后端仓库 `CLIProxyAPI-fork`
- 提交：`3de5922050e49289683aeb3f11b865e636d2cb7b`
- 标题：`Fix responses SSE passthrough for HTTP relays`

本次修复内容：

1. 透传完整 SSE event block，而不是按单行粗暴扫描
2. 保留 `event:` 行和空行分隔
3. `jsonPayload(...)` 改为解析完整 SSE block
4. 下游 HTTP handler 显式输出合法 SSE 分隔符

当前状态：

- 已本地验证
- 已推送到 `CLIProxyAPI-New`
- 还需要部署到 `gcphk` 当前运行的后端镜像，才能对线上入口生效

### 6.4 `Responses` WebSocket 通过 `gcphk` 中继

这条链路的目标不是“单纯能握手”，而是“在不绕过 API 用户策略的前提下支持 WebSocket”。

本地 `CPAM` 工作区中的未提交改动已经在做这件事，核心方向包括：

1. 只为精确路径 `/v1/responses` 处理 upgrade
2. 握手前先跑 API 用户策略检查
3. 建立 WebSocket 后，逐帧校验模型与额度
4. 使用 provider 凭据访问上游，而不是把客户端 API key 直接透传给 provider
5. 从上游终止帧提取 usage，并继续走现有使用统计链路

当前状态：

- 本地代码层面在推进
- 还未形成“已提交、已推送、已部署”的最终闭环
- 因此暂时不能把“公共入口下的 WebSocket 全量可用”标记为完成

### 6.5 Codex 背景压缩后 `No tool output found for function call ...`

这是另一条需要单独看待的问题，不能与 `gcphk` HTTP/WS 中继问题混为一谈。

已知事实：

1. 该错误出现在 `context_compacted` 之后的新 `response.create`
2. 本地曾在第三方 provider 模式下复现
3. 高概率与 `Responses + tool calls + compaction + websocket` 的兼容链有关

当前处理口径：

1. 本地保守配置可先用：
   - `supports_websockets = false`
   - `enable_request_compression = false`
2. 但这只是排障策略，不代表服务端问题已完全闭合
3. 后端 HTTP SSE 修复消除了其中一个大问题面，但不等于自动覆盖所有 compaction/tool-output 场景

参考文档：

- `/Volumes/Data/Downloads/codex_handoff_background_compression.md`

## 7. 当前已验证结果

### 7.1 后端本地验证

已完成：

1. `go test ./internal/runtime/executor -count=1`
2. `go test ./sdk/api/handlers/openai -count=1`
3. 本地 Docker 镜像构建
4. 本地临时容器 + mock upstream 联调
5. `curl` 验证 `/v1/responses` SSE 输出包含合法 `event:` / `data:` / 空行边界
6. `codex exec` 在 `supports_websockets=false` 场景下成功跑通，不再出现之前那类 HTTP 中断

### 7.2 `gcphk` 当前远端基线（最近一次已确认）

1. 主机别名：`ssh gcphk`
2. 主机：`hk-01`
3. 当前部署目录：
   - `/home/gcp/cpam2`
4. 当前容器：
   - `cpam2-backend`
   - `cpam2`
   - `cpam2-db`
5. 最近确认的镜像基线：
   - `cpam2-backend`: `jun9100/cli-proxy-api:gcphk-prod-20260325-http-prevresp-premerge-r1`
   - `cpam2`: `jun9100/cpa-new-cpamc-web:ws-policy-guard-20260324t080103z`
6. 端口基线：
   - `cpam2-backend`: `127.0.0.1:28517 -> 8317`
   - `cpam2`: `28085 -> 80`

说明：

- 这是“准备更新 `gcphk`”前最后一次明确记录到的远端基线
- 后续任何更新都应先以这个基线做备份和回滚锚点

## 8. 当前修复状态总表

### 8.1 已提交并已推送

1. 后端 `Responses` HTTP SSE 透传修复
   - 仓库：`CLIProxyAPI-New`
   - 提交：`3de59220`
   - 状态：已推送，待部署到 `gcphk`

### 8.2 已提交但仍需结合远端验证

1. `CPAM` 运行时限额与策略重载稳定化
   - 仓库：`CPAM`
   - 提交：`5b0babf`
   - 状态：已作为当前前端/控制面已提交基线，但“真实 `gcphk` key 回归”仍需继续确认

### 8.3 本地进行中，尚未提交

1. `/v1/responses` WebSocket 策略代理
2. API 用户有效天数默认值改为 `0`
3. 使用统计中补显示对应备注名
4. 管理 usage 聚合口径与时间戳归一化
5. Docker 打包和集成测试补充

### 8.4 不能标记为已关闭的问题

1. `gcphk` 公共入口下的 WebSocket 全量可用
2. API 用户 `0 -> 1 -> 0` 在真实远端 key 上的最终闭环验证
3. Codex 背景压缩 + tool calls 兼容链的完全闭合

## 9. 当前推荐的下一步

按照风险最低的顺序，推荐继续这样推进：

1. 先更新 `gcphk` 后端镜像到包含 `3de59220` 的版本
   - 只动 `cpam2-backend`
   - 不先动前端镜像

2. 更新前先备份：
   - `/home/gcp/cpam2/docker-compose.yml`
   - `/home/gcp/cpam2/docker-compose.override.backend-relay-continuation-fix.yml`
   - `docker inspect cpam2-backend`
   - 当前镜像 ID / tag

3. 更新后立即做最小回归：
   - `GET /v1/models`
   - HTTP `/v1/responses`
   - 管理页登录
   - API 用户管理页打开是否稳定

4. 若 HTTP 链路恢复稳定，再继续收敛 `CPAM` 本地的 WebSocket 代理改动

5. 在 `gcphk` 上使用真实测试 key 重新执行 `0 -> 1 -> 0` 回归
   - 必须同时观察：
     - 是否再报 `429`
     - 是否再出现“答非所问/降智”
     - 请求明细里是否仍出现 `auth_index=0` 且 token 全 `0`

## 10. 回滚基线

若 `gcphk` 更新后异常，回滚应优先恢复到最近明确可用的后端镜像：

- `jun9100/cli-proxy-api:gcphk-prod-20260325-http-prevresp-premerge-r1`

同时恢复：

1. 备份前的 compose 文件
2. 备份前的 override 文件
3. `cpam2-backend` 原镜像 tag

回滚完成后，至少复核：

1. 管理页可登录
2. API 用户管理页可打开
3. `/v1/models` 返回正常
4. 原有客户 key 不受影响

## 11. 一句话结论

当前最明确的结论是：

1. `gcphk` 必须继续作为唯一公共入口和 API 用户策略控制点
2. 关闭 WebSocket 后 HTTP 仍失败的根因，已确认在后端 `Responses` SSE 透传实现，修复已推送但尚待 `gcphk` 部署
3. API 用户 `0 -> 1 -> 0` 的“降智”问题，本质仍在 `gcphk/CPAM` 这一层的状态恢复和策略重载，不应再误判为 `sg` 原始上游问题
4. WebSocket 真正可用的前提不是“握手能过”，而是“策略不被绕开且 usage 仍可记录”
