#!/usr/bin/env bash
# 换发件邮箱/授权码的一键脚本：读 .secrets/email.env → 登录 → PUT 渠道配置 → 测试发送
#
# 用法：
#   1. 编辑 .secrets/email.env（.gitignore 已忽略，凭据不进库）
#   2. ./ops/set-email-channel.sh                    # 默认项目 3（FGV100）
#      KB_PROJECT_ID=4 ./ops/set-email-channel.sh    # 或换别的项目
#
# 退出码：0 = 配置写入成功且测试发送 ok；1 = 任何一步失败（附原因）。
# 纪律：脚本不回显任何凭据；输出只含 API 的掩码响应。
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SECRETS_FILE="${SECRETS_FILE:-$script_dir/../.secrets/email.env}"
API_BASE="${KB_API_BASE:-http://127.0.0.1:3100}"
PROJECT_ID="${KB_PROJECT_ID:-3}"

if [[ ! -f "$SECRETS_FILE" ]]; then
  cat <<EOF
✗ 缺少凭据文件 $SECRETS_FILE，请创建（示例）：
  KB_EMAIL_HOST=smtp.example.com
  KB_EMAIL_PORT=465
  KB_EMAIL_SECURE=true
  KB_EMAIL_USER=xxx@example.com
  KB_EMAIL_PASS=授权码
  KB_EMAIL_FROM=xxx@example.com
  KB_ADMIN_USER=admin
  KB_ADMIN_PASS=管理员密码
  KB_TEST_TO=测试收件邮箱
EOF
  exit 1
fi
# shellcheck disable=SC1090
source "$SECRETS_FILE"

for f in KB_EMAIL_HOST KB_EMAIL_PORT KB_EMAIL_USER KB_EMAIL_PASS KB_EMAIL_FROM KB_ADMIN_USER KB_ADMIN_PASS KB_TEST_TO; do
  if [[ -z "${!f:-}" ]]; then echo "✗ $SECRETS_FILE 缺少 $f"; exit 1; fi
done
[[ "$KB_EMAIL_PORT" =~ ^[0-9]+$ ]] || { echo "✗ KB_EMAIL_PORT 必须是数字"; exit 1; }
KB_EMAIL_SECURE="${KB_EMAIL_SECURE:-true}"
[[ "$KB_EMAIL_SECURE" == "true" || "$KB_EMAIL_SECURE" == "false" ]] || { echo "✗ KB_EMAIL_SECURE 只能是 true/false"; exit 1; }

json_escape() { local s=$1; s=${s//\\/\\\\}; s=${s//\"/\\\"}; printf '%s' "$s"; }

cookie="$(mktemp)"
trap 'rm -f "$cookie"' EXIT

# 1. 登录
login_code=$(curl -s -o /dev/null -c "$cookie" -X POST "$API_BASE/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"username\":\"$(json_escape "$KB_ADMIN_USER")\",\"password\":\"$(json_escape "$KB_ADMIN_PASS")\"}" \
  -w '%{http_code}' --max-time 30) || { echo "✗ 无法连接 $API_BASE"; exit 1; }
[[ "$login_code" == "200" ]] || { echo "✗ 登录失败（HTTP $login_code）：检查 KB_ADMIN_USER/KB_ADMIN_PASS"; exit 1; }
echo "✓ 登录成功（$KB_ADMIN_USER）"

# 2. PUT 渠道配置（整体覆盖旧配置）
put_body=$(curl -s -b "$cookie" -X PUT "$API_BASE/admin/projects/$PROJECT_ID/channels/email" \
  -H 'Content-Type: application/json' \
  -d "{\"config\":{\"host\":\"$(json_escape "$KB_EMAIL_HOST")\",\"port\":$KB_EMAIL_PORT,\"secure\":$KB_EMAIL_SECURE,\"user\":\"$(json_escape "$KB_EMAIL_USER")\",\"pass\":\"$(json_escape "$KB_EMAIL_PASS")\",\"from\":\"$(json_escape "$KB_EMAIL_FROM")\"},\"enabled\":true}" \
  -w '\n%{http_code}' --max-time 30)
put_code="${put_body##*$'\n'}"
[[ "$put_code" == "200" ]] || { echo "✗ 写入配置失败（HTTP $put_code）：${put_body%$'\n'*}"; exit 1; }
echo "✓ 渠道配置已写入（项目 $PROJECT_ID）：${put_body%$'\n'*}"

# 3. 测试发送（必做——PUT 不校验配置好坏，只有真发一条才算数）
test_body=$(curl -s -b "$cookie" -X POST "$API_BASE/admin/projects/$PROJECT_ID/channels/email/test" \
  -H 'Content-Type: application/json' \
  -d "{\"address\":\"$(json_escape "$KB_TEST_TO")\"}" \
  -w '\n%{http_code}' --max-time 120)
test_code="${test_body##*$'\n'}"
test_json="${test_body%$'\n'*}"
if [[ "$test_code" == "200" && "$test_json" == *'"ok":true'* ]]; then
  echo "✓ 测试邮件已发送到 $KB_TEST_TO，请查收（含垃圾箱）确认"
else
  echo "✗ 测试发送失败（HTTP $test_code）：$test_json"
  echo "  配置已写入但未验证通过——修正凭据后重跑本脚本即可"
  exit 1
fi
