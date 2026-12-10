#!/usr/bin/env bash
# تجربة توليد موسيقى عبر OpenRouter (Lyria). استخدم في Termux أو أي بيئة Bash.
# المتطلبات: curl, jq (اختياري للاستخراج المتقدم)
# التصدير: export OPENROUTER_API_KEY="sk-or-..."
set -euo pipefail

PROMPT="${1:-A calm 30 seconds piano melody for relaxation, soft, no vocals}"
MODEL="${OPENROUTER_LYRIA_MODEL:-google/lyria-3-pro-preview}"
OUT="${OPENROUTER_OUTPUT_FILE:-lyria_output.mp3}"

if [[ -z "${OPENROUTER_API_KEY:-}" ]]; then
  echo "خطأ: عيّن OPENROUTER_API_KEY أولاً." >&2
  echo "مثال: export OPENROUTER_API_KEY=\"...\"" >&2
  exit 2
fi

echo "[i] نموذج: $MODEL"
echo "[i] الطلب: $PROMPT"

RESP="$(curl -sS -w '\n__HTTP_STATUS__:%{http_code}\n' 'https://openrouter.ai/api/v1/chat/completions' \
  -H "Authorization: Bearer $OPENROUTER_API_KEY" \
  -H "Content-Type: application/json" \
  -H 'HTTP-Referer: https://midad.local' \
  -H 'X-Title: Midad OpenCode Lyria Test' \
  -d "$(python3 -c 'import json,os,sys; p=sys.argv[1]; m=sys.argv[2]; print(json.dumps({"model":m,"messages":[{"role":"user","content":p}]}))' "$PROMPT" "$MODEL")")" || true

BODY="$(echo "$RESP" | sed '/__HTTP_STATUS__:/d')"
STATUS="$(echo "$RESP" | grep '__HTTP_STATUS__:' | cut -d: -f2 || true)"

echo "[i] HTTP: ${STATUS:-unknown}"
echo "$BODY" | head -c 4000
echo ""

if [[ "${STATUS:-}" != "200" ]]; then
  echo "[!] فشل الطلب (راجع الاستجابة أعلاه). قد يتطلب نموذج/صلاحية مختلفة على OpenRouter." >&2
  exit 1
fi

# محاولة استخراج محتوى: قد يكون نص base64 أو URL حسب استجابة المزود
if command -v jq >/dev/null 2>&1; then
  CONTENT="$(echo "$BODY" | jq -r '.choices[0].message.content // empty')"
else
  CONTENT=""
fi

if [[ -n "${CONTENT:-}" ]]; then
  echo "[i] تم استلام محتوى من الاستجابة (قد تحتاج تحويل base64/URL حسب الصيغة). تم حفظ الاستجابة الكاملة في lyria_response.json"
  echo "$BODY" > lyria_response.json
  echo "[i] انظر lyria_response.json لمعرفة الصيغة (audio/base64 أو رابط)."
else
  echo "[!] لم يتم العثور على choices[0].message.content عبر jq. تم حفظ الاستجابة في lyria_response.json"
  echo "$BODY" > lyria_response.json
fi
