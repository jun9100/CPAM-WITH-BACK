# CPAM 项目总览（自研分支）

更新时间：2026-03-18

## 1. 项目定位

本仓库基于 `Cli-Proxy-API-Management-Center` 二次开发，目标是把原本偏“代理配置管理”的控制台，扩展为可直接面向客户/API 分销场景使用的管理中心。

当前分支重点能力：

1. API 用户管理（备注、建立时间、有效期、到期时间、启用状态）
2. API Key 自动生成
3. 单用户模型白名单
4. 单用户额度限制（`5小时 / 7天 / 总量 / quota-limit`）
5. 用量统计与剩余额度展示
6. Telegram 命令接入（新增账号、查询剩余时间、剩余额度等）
7. PostgreSQL 持久化 API 用户策略与 usage 事件
8. `gcphk` 自定义 Docker 代理层兼容 `/api/*` 路径

## 2. 当前架构

核心由 3 层组成：

1. `cli_proxy_api_cpam`
   - 上游 CLI Proxy API 后端
   - 提供 `/v0/management/*` 与 `/v1/*`

2. `cpamc_web`
   - 自定义前端静态站点 + Node 代理层
   - 对管理端、运行时接口做统一入口
   - 额外承担 API 用户运行时拦截、模型过滤、限额校验、usage 记录

3. `cpam_db`
   - PostgreSQL
   - 持久化 API 用户策略与 usage 事件

## 3. 关键目录

1. `src/`
   - React + Vite 前端源码
   - API 用户管理、TG 模块、模型选择、统计展示等页面逻辑

2. `docker/server.mjs`
   - 自定义 Node 代理服务
   - 本分支最关键的运行时增强点基本都在这里

3. `docker-compose.yml`
   - 本地/服务器多容器编排入口

4. `docker/postgres/init/001_cpamc.sql`
   - PostgreSQL 初始化表结构

5. `docs/`
   - 排障、迁移、策略验证等交付文档

6. `scripts/`
   - 辅助验证脚本

## 4. 这次二开的核心增强

### 4.1 API 用户管理

相较原始 `api-keys` 列表，新增了更适合客户管理的字段：

1. 名称 / 备注
2. 建立时间
3. 有效期天数
4. 过期时间
5. 启用状态
6. 配额计量方式（`tokens` / `requests`）
7. `limit-5h`
8. `limit-weekly`
9. `limit-total`
10. `quota-limit`
11. 可使用模型列表

### 4.2 运行时强制策略

由 `cpamc_web` 在请求路径上执行：

1. 禁用 key 拦截
2. 过期 key 拦截
3. 模型白名单过滤
4. 额度超限拦截
5. usage 事件记录

### 4.3 数据库存储

新增数据库后，策略与统计不再只依赖临时文件，更适合长期运行：

1. `cpam_api_user_policies`
2. `cpam_api_user_usage_events`

### 4.4 TG 模块

支持在 Telegram 侧通过命令：

1. 新增 API 账号
2. 查询剩余有效期
3. 查询剩余额度
4. 同步用户可用模型

## 5. gcphk 这次修复结论

线上“无法连接”的核心问题，实质上是自定义 CPAM Web 在历史兼容场景下缺少 `/api/*` 代理兼容时，可能把接口请求回退到前端静态页，表现为：

1. 接口返回 HTML 而不是 JSON
2. 页面提示无法连接
3. 巡检脚本/兼容脚本误判服务异常

已完成修复：

1. `/api/v0/management/*` -> 自动转发到 `/v0/management/*`
2. `/api/v1/*` -> 自动转发到 `/v1/*`
3. `/api/health` -> 返回 JSON 健康状态

## 6. 当前建议的阅读顺序

1. `README_CN.md`
   - 中文总入口

2. `docs/PROJECT_OVERVIEW_CN.md`
   - 先快速理解项目结构与改造重点

3. `docs/GCPHK_RUNTIME_TROUBLESHOOTING_CN.md`
   - 线上排障、`gcphk` 复盘、本地容器复现实验

4. `docs/API_USER_RUNTIME_POLICY_CN.md`
   - API 用户策略验证命令速查

5. `docs/API_USER_RUNTIME_GUARD_AND_USAGE_CN.md`
   - 运行时守卫与 usage 统计说明

6. `docs/DB_MIGRATION_CN.md`
   - 数据库模式部署与迁移

## 7. 建议的后续工作

1. 为 API 用户策略补后台定时巡检/预警
2. 为 TG 模块补更完整的命令权限控制
3. 为 usage/限额增加数据库级报表查询接口
4. 为 `gcphk` / `sg` 等多节点场景补统一同步策略
