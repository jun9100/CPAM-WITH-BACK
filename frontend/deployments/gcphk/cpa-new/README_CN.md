# gcphk 可用版部署快照

这是 2026-03-19 在 `gcphk` 上验证通过的 `cpa-new` 脱敏部署快照，用于保存当前正常版本的生产结构与回滚锚点。

## 当前结构
- 容器名：`cpa-new`、`cpa-new-backend`
- 端口：`28084`
- 数据库：外部 PostgreSQL
- 数据库地址：`10.140.15.216:5432`
- 前端登录管理密码与扩展管理接口密码已统一

## 当前已验证版本
- `X-CPAMC-Web-Revision`: `f5a8e4976e72`
- `X-CPAMC-Web-Build-Time`: `2026-03-19T12:51:42.000Z`
- `api/health`: 正常
- 登录页：正常渲染
- Dashboard：正常进入
- `#/api-users`：正常加载

## 当前服务器侧完整备份

`gcphk` 上已额外生成一份“可直接回滚”的完整备份：

- 目录：`/home/gcp/backups/cpa-new-known-good-20260319T125817Z`
- 压缩包：`/home/gcp/backups/cpa-new-known-good-20260319T125817Z.tar.gz`

该完整备份包含：

1. `.env`
2. `config.yaml`
3. `docker-compose.yml`
4. `Dockerfile`
5. `docker/server.mjs`
6. `dist/`
7. `auths/`
8. `runtime/`
9. `logs/`

仓库中的当前目录仅保留脱敏后的结构和说明，不保存生产密钥。

## 文件说明
- `docker-compose.yml`：当前 `gcphk` 可用版编排
- `.env.example`：脱敏后的环境变量示例
- `CURRENT_STATE_CN.md`：当前已验证状态与回滚入口

## 关于 `docker-compose.yml` 中的 `build.context`

线上 `gcphk:/home/gcp/cpa-new/docker-compose.yml` 的 `build.context` 为 `.`。

仓库快照中为了便于直接从仓库根目录复用已有：

1. `Dockerfile`
2. `docker/server.mjs`
3. `dist/`

这里保留为：

```yaml
build:
  context: ../../..
  dockerfile: Dockerfile
```

这属于“仓库内可复现写法”，不是线上差异故障。

## 使用说明
1. 复制 `.env.example` 为 `.env` 并填入真实密码
2. 准备以下持久化文件或目录：
   - `config.yaml`
   - `auths/`
   - `logs/`
   - `runtime/`
3. 在该目录执行：
```bash
docker compose up -d --build
```

## 注意事项
- 不要把生产 `config.yaml`、`.env`、`auths/`、`runtime/`、`logs/` 直接提交到仓库
- 当前仓库保存的是可复现结构和说明，不包含生产密钥
- 如果需要完全复刻线上，请以 `gcphk:/home/gcp/cpa-new` 为准

## 已验证结果
- 登录页可用
- Dashboard 可用
- `#/api-users` 正常渲染
- `/v0/management/config` 正常
- `/v0/management/api-user-management/users` 正常
- `/v0/management/usage` 正常
