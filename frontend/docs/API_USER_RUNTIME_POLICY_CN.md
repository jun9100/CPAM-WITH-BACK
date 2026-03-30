# API 用户运行时策略说明（CPAMC）

本文档用于交付和验收以下能力：

- API 用户按模型白名单访问（`available-models`）
- API 用户过期/禁用拦截（`expires-at` / `enabled`）
- API 用户额度限制（`limit-5h` / `limit-weekly` / `limit-total` / `quota-limit`）
- API 用户统计展示（请求数、Token、额度消耗、失败率、最近使用）

## 1. 本地容器使用 gcphk 数据测试

```bash
cd /Volumes/Data/vscode/CPAM

# 1) 拉取线上配置（可选）
scp gcphk:/home/gcp/cpam-gcphk/config.yaml ./config.yaml

# 2) 构建并启动本地容器
docker compose down
docker compose up -d --build

# 3) 查看容器日志（确认已加载 api-user policy）
docker compose logs --tail=80 cpamc-web
```

## 2. 验证命令（模型白名单）

```bash
BASE_URL="http://127.0.0.1:8317"
API_KEY="替换为某个 API 用户 key"

# 模型列表应仅返回该 key 可用模型
curl -sS -H "Authorization: Bearer ${API_KEY}" "${BASE_URL}/v1/models" | jq -r '.data[].id'

# 请求一个不在白名单的模型，应返回 403 model_not_allowed
curl -sS -i \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  "${BASE_URL}/v1/chat/completions" \
  -d '{"model":"grok-4","messages":[{"role":"user","content":"hi"}],"max_tokens":16}'
```

## 3. 验证命令（管理端 usage + API 用户统计）

```bash
BASE_URL="http://127.0.0.1:8317"
MANAGEMENT_KEY="替换为管理密钥"

curl -sS -H "Authorization: Bearer ${MANAGEMENT_KEY}" \
  "${BASE_URL}/v0/management/usage" | jq '.usage.apis | keys'
```

在 API 用户页面应可看到对应 key 的：

- 请求数
- Token 数
- 额度消耗
- 失败率
- 最近使用时间

## 4. 验证命令（额度限制）

建议将目标用户额度临时调小（例如 `limit-5h=1`），保存后执行：

```bash
BASE_URL="http://127.0.0.1:8317"
API_KEY="替换为该用户 key"

# 第 1 次请求通常成功
curl -sS -i \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  "${BASE_URL}/v1/chat/completions" \
  -d '{"model":"gpt-5","messages":[{"role":"user","content":"hello"}],"max_tokens":8}'

# 达到额度后应返回 429 quota_exceeded
curl -sS -i \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  "${BASE_URL}/v1/chat/completions" \
  -d '{"model":"gpt-5","messages":[{"role":"user","content":"hello again"}],"max_tokens":8}'
```

## 5. 验证命令（有效期）

将用户 `expires-at` 改成过去时间并保存，再请求：

```bash
BASE_URL="http://127.0.0.1:8317"
API_KEY="替换为该用户 key"

curl -sS -i \
  -H "Authorization: Bearer ${API_KEY}" \
  "${BASE_URL}/v1/models"
```

应返回 `403 api_key_expired`。

