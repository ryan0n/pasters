#!/usr/bin/env bash
# Exercises a running server end to end: scripts/smoke-test.sh [url]
# Needs curl and jq. Creates one paste and deletes it again.
set -euo pipefail

base=${1:-http://localhost:8000}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
header() { awk -v name="$1:" 'tolower($1) == name { print $2 }' "$tmp/headers" | tr -d '\r'; }

printf '# smoke test\n\n"quoted" \\ and\ttabbed\n' > "$tmp/paste"

curl -fsS -D "$tmp/headers" --data-binary "@$tmp/paste" "$base/?expires=1d" > "$tmp/url"
url=$(cat "$tmp/url")
id=${url##*/}
token=$(header x-delete-token)
[[ -n $id && -n $token ]] || fail "upload returned no ID or delete token"
echo "ok: created $id"

curl -fsS -D "$tmp/headers" "$base/$id" | cmp - "$tmp/paste" || fail "raw paste differs"
[[ $(header x-paste-expires-in) == 1 ]] || fail "wrong expiry header"
echo "ok: raw content and expiry"

curl -fsS "$base/$id.md" -o "$tmp/page"
grep -q 'class="markdown-body"><h1>' "$tmp/page" || fail "markdown not rendered"
curl -fsS "$base/$id.txt" -o "$tmp/page"
grep -q 'id="paste-content"' "$tmp/page" || fail "viewer page broken"
echo "ok: rendered pages"

curl -fsS "$base/documents/$id" | jq -j .data | cmp - "$tmp/paste" || fail "Hastebin JSON differs"
echo "ok: Hastebin API"

curl -fsS -o /dev/null -D "$tmp/headers" --data-binary "@$tmp/paste" "$base/preview"
[[ $(header content-security-policy) == "sandbox;" ]] || fail "preview is not sandboxed"
echo "ok: preview"

for asset in editor.js markdown.css normalize.css; do
  [[ $(status "$base/$asset") == 200 ]] || fail "missing asset $asset"
done
echo "ok: static assets"

[[ $(status -X DELETE "$base/d/${id}AAAAAAAAAAAAAAAA") == 404 ]] || fail "bad delete token accepted"
[[ $(status -X DELETE "$base/d/$token") == 200 ]] || fail "delete refused"
[[ $(status "$base/$id") == 404 ]] || fail "paste still there after delete"
echo "ok: delete"
