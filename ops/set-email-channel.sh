#!/usr/bin/env bash
# 换发件邮箱/授权码的一键脚本：读 .secrets/email.env → 登录 → PUT 渠道配置 → 测试发送
#
# 用法：
#   1. 编辑 .secrets/email.env（.gitignore 已忽略，凭据不进库）
#      凭据按字面读取，不做 shell 展开：授权码里的 $、反引号等原样写入即可，
#      不需要转义；行首 # 是注释，成对的包裹引号会被去掉。
#   2. ./ops/set-email-channel.sh [项目id]            # 位置参数 = 项目 id；省略时只有一个项目就自动选中
#      KB_PROJECT_ID=4 ./ops/set-email-channel.sh    # 也可以用环境变量指定（位置参数优先）
#
# 退出码：0 = 配置写入成功且测试发送 ok；1 = 任何一步失败（附原因）。
# 纪律：脚本不回显任何凭据；输出只含 API 的掩码响应。
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SECRETS_FILE="${SECRETS_FILE:-$script_dir/../.secrets/email.env}"
API_BASE="${KB_API_BASE:-http://127.0.0.1:3100}"
PROJECT_ID="${KB_PROJECT_ID:-}"
if (( $# > 1 )); then echo "✗ 最多一个参数（项目 id）"; exit 1; fi
if (( $# == 1 )); then
  [[ "$1" =~ ^[0-9]+$ ]] || { echo "✗ 项目 id 必须是数字：$1"; exit 1; }
  PROJECT_ID="$1"
fi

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

  注：值是字面文本，含 $ 等字符无需转义（如 KB_EMAIL_PASS=abc$def 会原样使用）。
EOF
  exit 1
fi

# 按字面解析凭据文件，不 source：source 会让 $xxx 被 shell 展开，
# set -u 下授权码含 $ 会直接以 unbound variable 退出。
load_secrets() {
  local file=$1 line key val
  local lineno=0
  local re='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$'
  while IFS= read -r line || [[ -n "$line" ]]; do
    lineno=$((lineno + 1))
    line=${line%$'\r'}
    [[ "$line" =~ ^[[:space:]]*$ || "$line" =~ ^[[:space:]]*# ]] && continue
    if [[ ! "$line" =~ $re ]]; then
      echo "✗ $file 第 $lineno 行不是合法的 KEY=VALUE"
      exit 1
    fi
    key=${BASH_REMATCH[2]}
    val=${BASH_REMATCH[3]}
    if [[ ${#val} -ge 2 &&
          ( "${val:0:1}" == '"' && "${val: -1}" == '"' ||
            "${val:0:1}" == "'" && "${val: -1}" == "'" ) ]]; then
      val=${val:1:${#val}-2}
    fi
    printf -v "$key" '%s' "$val"
    export "$key"
  done < "$file"
}
load_secrets "$SECRETS_FILE"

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

# 项目列表（id + 名称 + 产品/项目 slug）；用于自动选项目与 404 提示。
# 不依赖 jq/node：ProjectViewDto 的键序固定为 id,productSlug,slug,name。
list_projects() {
  local json
  json="$(curl -s -b "$cookie" "$API_BASE/projects" --max-time 30)" || return 1
  printf '%s' "$json" | grep -oE '"id":[0-9]+,"productSlug":"[^"]*","slug":"[^"]*","name":"[^"]*"' \
    | sed -E 's/^"id":([0-9]+),"productSlug":"([^"]*)","slug":"([^"]*)","name":"([^"]*)"$/\1\t\4（\2\/\3）/' || true
}

# 2. 解析项目：KB_PROJECT_ID 优先；未设时仅一个项目自动选中，多个则列出要求指定
if [[ -z "$PROJECT_ID" ]]; then
  project_list="$(list_projects)" || { echo "✗ 无法获取项目列表 $API_BASE"; exit 1; }
  project_count="$(printf '%s\n' "$project_list" | grep -c . || true)"
  case "$project_count" in
    0) echo "✗ 系统里还没有项目，请先在管理端创建/导入项目"; exit 1;;
    1) PROJECT_ID="${project_list%%$'\t'*}"
       echo "✓ 自动选中唯一项目：$project_list";;
    *) echo "✗ 有多个项目，请用 KB_PROJECT_ID 指定："
       printf '  %s\n' "$project_list"
       exit 1;;
  esac
fi

# 3. PUT 渠道配置（整体覆盖旧配置）
put_body=$(curl -s -b "$cookie" -X PUT "$API_BASE/admin/projects/$PROJECT_ID/channels/email" \
  -H 'Content-Type: application/json' \
  -d "{\"config\":{\"host\":\"$(json_escape "$KB_EMAIL_HOST")\",\"port\":$KB_EMAIL_PORT,\"secure\":$KB_EMAIL_SECURE,\"user\":\"$(json_escape "$KB_EMAIL_USER")\",\"pass\":\"$(json_escape "$KB_EMAIL_PASS")\",\"from\":\"$(json_escape "$KB_EMAIL_FROM")\"},\"enabled\":true}" \
  -w '\n%{http_code}' --max-time 30)
put_code="${put_body##*$'\n'}"
if [[ "$put_code" != "200" ]]; then
  echo "✗ 写入配置失败（HTTP $put_code）：${put_body%$'\n'*}"
  if [[ "$put_body" == *'"项目不存在"'* ]]; then
    echo "  项目 $PROJECT_ID 不存在。当前项目列表（KB_PROJECT_ID=<id> 指定）："
    project_list="$(list_projects)" && printf '  %s\n' "$project_list"
  fi
  exit 1
fi
echo "✓ 渠道配置已写入（项目 $PROJECT_ID）：${put_body%$'\n'*}"

# 4. 测试发送（必做——PUT 不校验配置好坏，只有真发一条才算数）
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
