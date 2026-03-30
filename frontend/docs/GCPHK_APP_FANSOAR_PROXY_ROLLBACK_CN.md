# `app.fansoar.com` 反代去重与回滚说明

更新时间：2026-03-19

## 1. 文档目的

用于记录 `gcphk` 上 `app.fansoar.com` 站点的这次反代调整：

1. 管理页与管理接口的强缓存控制由 `cpamc-web` 主控。
2. OpenResty 反代层删除重复的 `Cache-Control / Pragma / Expires / Surrogate-Control` 注入。
3. 保留 `/` 到 `/management.html` 的 302 跳转及其 `no-store` 头。
4. 提供可直接执行的备份、回滚、验证步骤。

## 2. 本次变更摘要

变更文件：

```bash
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf
```

本次保留：

1. `location = /`
   - 继续返回 `302 /management.html`
   - 继续附加强 `no-store`
2. `location = /management.html`
3. `location ^~ /v0/management`
4. `location ^~ /api/v0/management`
5. `location ^~ /`

本次删除：

1. `location = /management.html` 内重复的：
   - `add_header Cache-Control ...`
   - `add_header Pragma ...`
   - `add_header Expires ...`
   - `add_header Surrogate-Control ...`
2. `location ^~ /v0/management` 内同类重复头
3. `location ^~ /api/v0/management` 内同类重复头
4. `location ^~ /` 内的 `add_header Cache-Control "no-cache" always;`

## 3. 当前正确口径

缓存头主控分层：

1. `cpamc-web`
   - 对 `management.html`、`/api/health`、管理接口返回强 `no-store`
   - 返回：
     - `X-CPAMC-Web-Revision`
     - `X-CPAMC-Web-Build-Time`
2. OpenResty
   - 仅在 `location = /` 这类跳转入口保留强 `no-store`
   - 不再重复给真正的管理页和管理接口叠加第二组缓存头

这样做的好处：

1. 外部响应头更干净
2. 更容易区分“是前端容器旧了”还是“反代缓存/未 reload”
3. 浏览器和反代链路排障时，不会因为两组相同头而误判

## 4. 现场备份文件

当前已知备份：

```bash
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf.bak-20260318-140024
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf.bak-20260319071113
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf.bak.20260318T154014Z
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf.bak.20260319111441.no_store
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf.bak.20260319122450
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf.bak.20260319122512
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf.bak.20260319T091455Z.cpa-new-28084
```

建议每次再改前仍额外生成一个新备份：

```bash
ssh gcphk 'conf=/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf; sudo cp "$conf" "${conf}.bak.$(date +%Y%m%d%H%M%S)"'
```

## 5. 正确的 reload 方式

重点：`gcphk` 上的 OpenResty 运行在 1Panel 容器里。

站点配置源文件在宿主机：

```bash
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf
```

真正加载配置的是容器：

```bash
1Panel-openresty-YRWc
```

因此正确流程是：

```bash
ssh gcphk 'docker exec 1Panel-openresty-YRWc openresty -t'
ssh gcphk 'docker exec 1Panel-openresty-YRWc openresty -s reload'
```

不要只做下面这种动作：

```bash
ssh gcphk 'sudo systemctl reload openresty'
```

原因：

1. 宿主机不存在 `openresty.service`
2. 宿主机直接执行 `openresty` 也不一定有正确二进制路径
3. 即使源文件已改，未在容器内 reload 时，外部流量仍可能继续使用旧配置

## 6. 验证命令

### 6.1 域名侧

```bash
curl -k -sSI https://app.fansoar.com/management.html | sed -n '1,20p'
```

期望：

1. 只有一组：
   - `cache-control`
   - `pragma`
   - `expires`
   - `surrogate-control`
2. 包含：
   - `x-cpamc-web-revision`
   - `x-cpamc-web-build-time`

### 6.2 容器侧

```bash
ssh gcphk 'curl -sSI http://127.0.0.1:28084/management.html | sed -n "1,20p"'
```

期望：

1. 与域名侧看到同样的 `X-CPAMC-Web-*` 头
2. 同样只返回一组缓存控制头

### 6.3 容器 reload 校验

```bash
ssh gcphk 'docker exec 1Panel-openresty-YRWc openresty -t && docker exec 1Panel-openresty-YRWc openresty -s reload'
```

## 7. 回滚步骤

### 7.1 回滚到最近一个备份

以 `root.conf.bak.20260319122450` 为例：

```bash
ssh gcphk '
  set -e
  conf=/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf
  bak=/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf.bak.20260319122450
  sudo cp "$bak" "$conf"
  docker exec 1Panel-openresty-YRWc openresty -t
  docker exec 1Panel-openresty-YRWc openresty -s reload
'
```

### 7.2 回滚后验证

```bash
curl -k -sSI https://app.fansoar.com/management.html | sed -n '1,20p'
ssh gcphk 'curl -sSI http://127.0.0.1:28084/management.html | sed -n "1,20p"'
```

判定口径：

1. 页面能正常打开
2. 管理接口仍可用
3. 若回滚后重新出现双份缓存头，但页面无异常，可先视为“可用但不够干净”的保底状态

## 8. 常见误区

1. 只改宿主机 `root.conf`，不 reload 1Panel OpenResty 容器
2. 用 `HEAD /management.html` 判断页面状态
3. 把 `x-cpa-version` 当成 `management.html` 的页面版本
4. 看到双份缓存头就误判为业务故障

## 9. 推荐排障顺序

1. 先看 `https://app.fansoar.com/management.html` 响应头
2. 再看 `http://127.0.0.1:28084/management.html` 响应头
3. 对比 `X-CPAMC-Web-Revision`
4. 若两边不一致，优先处理 OpenResty 容器 reload
5. 若两边一致但浏览器还卡住，再排查浏览器缓存或旧标签页
