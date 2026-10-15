#!/usr/bin/env bash
# 端到端验收：鉴权 → 签发上传 URL → 直传 R2 → commit → 下载 → 列表 → 删除。
#
# 用法：
#   ./scripts/e2e.sh                                    # 默认打本地 http://127.0.0.1:8791
#   WORKER_URL=https://你的worker.workers.dev ./scripts/e2e.sh
#
# 凭据从环境变量读取：TOKEN（AUTH_TOKENS 中的任一令牌）。
set -euo pipefail

WORKER_URL="${WORKER_URL:-http://127.0.0.1:8791}"
TOKEN="${TOKEN:-}"

if [ -z "$TOKEN" ]; then
  echo "✘ 缺少凭据：请设置 TOKEN 环境变量（wrangler secret AUTH_TOKENS 中的令牌）" >&2
  exit 1
fi
command -v jq >/dev/null 2>&1 || { echo "✘ 需要 jq 解析响应" >&2; exit 1; }

echo "▶ GET $WORKER_URL/health"
curl -sf -m 5 "$WORKER_URL/health" || { echo "✘ /health 无响应，worker 是否在运行？" >&2; exit 1; }
echo

echo "▶ 未带令牌应返回 401"
CODE="$(curl -s -o /dev/null -w "%{http_code}" -X POST "$WORKER_URL/v1/uploads" \
  -H 'content-type: application/json' -d '{"contentType":"image/png"}')"
[ "$CODE" = "401" ] && echo "✔ 401" || { echo "✘ 期望 401，得到 $CODE" >&2; exit 1; }

echo "▶ POST /v1/uploads"
RES="$(curl -sf -X POST "$WORKER_URL/v1/uploads" \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"filename":"e2e.png","contentType":"image/png","sizeBytes":20}')"
KEY="$(printf '%s' "$RES" | jq -r .key)"
UPLOAD_URL="$(printf '%s' "$RES" | jq -r .uploadUrl)"
echo "  key=$KEY"

# 20 字节的最小 PNG 头（魔数嗅探通过即可，无需完整图片）
printf '\x89\x50\x4e\x47\x0d\x0a\x1a\x0a\x00\x00\x00\x0d\x49\x48\x44\x52\x00\x00\x00\x01' > /tmp/e2e_image.png

echo "▶ PUT 直传 R2（不经 Worker）"
CODE="$(curl -s -o /dev/null -w "%{http_code}" -X PUT "$UPLOAD_URL" \
  -H "content-type: image/png" --data-binary @/tmp/e2e_image.png)"
[ "$CODE" = "200" ] && echo "✔ HTTP 200" || { echo "✘ 直传失败 HTTP $CODE（检查 R2 凭证与桶名）" >&2; exit 1; }

echo "▶ POST /v1/files/$KEY/commit"
curl -sf -X POST "$WORKER_URL/v1/files/$KEY/commit" -H "authorization: Bearer $TOKEN"; echo

echo "▶ GET /v1/files/$KEY/url 并下载校验魔数"
URL="$(curl -sf "$WORKER_URL/v1/files/$KEY/url" -H "authorization: Bearer $TOKEN" | jq -r .url)"
curl -sf "$URL" -o /tmp/e2e_downloaded.bin
if head -c 8 /tmp/e2e_downloaded.bin | od -An -tx1 | tr -s ' ' | grep -q '89 50 4e 47'; then
  echo "✔ PNG 魔数一致"
else
  echo "✘ 下载内容魔数不符" >&2
  exit 1
fi

echo "▶ GET /v1/files 列表包含该 key"
curl -sf "$WORKER_URL/v1/files?limit=100" -H "authorization: Bearer $TOKEN" \
  | jq -e --arg k "$KEY" '.files | map(.key) | index($k) != null' >/dev/null \
  && echo "✔ 已在列表中"

echo "▶ DELETE /v1/files/$KEY"
curl -sf -X DELETE "$WORKER_URL/v1/files/$KEY" -H "authorization: Bearer $TOKEN"; echo

echo "✔ 端到端通过"
