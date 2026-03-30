# gcphk 当前正常版本状态

更新时间：2026-03-19

## 1. 当前 live 口径

主机：

- `gcphk`

目录：

- `/home/gcp/cpa-new`

容器：

1. `cpa-new`
2. `cpa-new-backend`

端口：

- `28084`

域名入口：

- `https://app.fansoar.com/management.html#/`

## 2. 当前已验证版本头

管理页：

```http
X-CPAMC-Web-Revision: f5a8e4976e72
X-CPAMC-Web-Build-Time: 2026-03-19T12:51:42.000Z
```

说明：

1. 该版本已修复登录页在浏览器中卡死为 loading spinner 的问题。
2. 根因是前端 `auth store` 在 rehydrate 阶段存在初始化时序错误。
3. 当前版本同时包含登录页“清理登录信息”按钮，便于清除本地残留登录状态。

## 3. 当前已验证功能

1. 登录页正常渲染
2. 输入管理密码后可进入 Dashboard
3. `/v0/management/config` 返回 `200`
4. `/v1/models` 返回 `200`
5. `#/api-users` 正常加载
6. `usage` 数据接口可用

## 4. 当前服务器完整备份

目录：

- `/home/gcp/backups/cpa-new-known-good-20260319T125817Z`

压缩包：

- `/home/gcp/backups/cpa-new-known-good-20260319T125817Z.tar.gz`

说明：

1. 这是服务器侧“可直接回滚”的完整备份。
2. 与仓库中的脱敏快照不同，它包含运行态文件与日志。

## 5. 回滚建议

如果只是要恢复结构说明或核对编排，请优先看当前目录：

- `deployments/gcphk/cpa-new/`

如果线上真的需要回滚，请优先使用服务器侧完整备份：

- `/home/gcp/backups/cpa-new-known-good-20260319T125817Z`

不要直接用仓库脱敏快照覆盖：

1. `.env`
2. `config.yaml`
3. `auths/`
4. `runtime/`
5. `logs/`

## 6. 快速核对命令

```bash
ssh gcphk 'cd /home/gcp/cpa-new && docker compose ps'
ssh gcphk 'curl -sSI http://127.0.0.1:28084/management.html | sed -n "1,20p"'
ssh gcphk 'curl -sS http://127.0.0.1:28084/api/health'
```
