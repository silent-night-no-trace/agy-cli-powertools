#!/bin/sh
set -eu

UPSTREAM_REMOTE="${UPSTREAM_REMOTE:-upstream}"
UPSTREAM_BRANCH="${UPSTREAM_BRANCH:-main}"
UPSTREAM_URL="https://github.com/WhiteBr1ck/agy-powertools.git"

if ! git remote get-url "$UPSTREAM_REMOTE" >/dev/null 2>&1; then
  echo "Adding remote '$UPSTREAM_REMOTE' -> $UPSTREAM_URL"
  git remote add "$UPSTREAM_REMOTE" "$UPSTREAM_URL"
fi

echo "Fetching $UPSTREAM_REMOTE/$UPSTREAM_BRANCH..."
git fetch "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH"

CORE_FILES="
lib/account-file.mjs
lib/acp-discovery.mjs
lib/analytics.mjs
lib/atomic-fs.mjs
lib/context.mjs
lib/credential-vault.mjs
lib/dashboard.mjs
lib/database.mjs
lib/pricing.mjs
lib/progress.mjs
lib/protobuf.mjs
lib/proxy.mjs
lib/sensitive-text.mjs
lib/session-parser.mjs
lib/ssh-account.mjs
lib/wsl.mjs
tests/context.test.mjs
tests/dashboard.test.mjs
tests/progress.test.mjs
tests/proxy.test.mjs
"

echo "Syncing core modules from $UPSTREAM_REMOTE/$UPSTREAM_BRANCH..."
# shellcheck disable=SC2086
git checkout "$UPSTREAM_REMOTE/$UPSTREAM_BRANCH" -- $CORE_FILES

echo ""
echo "Changed files:"
git status -sb
echo ""
echo "Running test suite..."
npm test
