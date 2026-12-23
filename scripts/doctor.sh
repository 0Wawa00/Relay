#!/bin/sh
set -eu

fail() {
    echo "doctor: $*" >&2
    exit 1
}

case "$(uname -s)" in
    Darwin|Linux) echo "Platform: $(uname -sm)" ;;
    *) fail "Expected macOS or Linux for offline checks" ;;
esac

for tool in node pnpm python3.12 uv; do
    command -v "$tool" >/dev/null || fail "Missing $tool on PATH"
done
for file in pnpm-lock.yaml uv.lock; do
    test -s "$file" || fail "Missing or empty $file"
done

node_version=$(node -v)
case "$node_version" in
    v24.*) ;;
    *) fail "Expected Node.js 24.x, got $node_version" ;;
esac
manager=$(node -p "require('./package.json').packageManager")
actual="pnpm@$(pnpm --version)"
test "$actual" = "$manager" || fail "Expected $manager, got $actual"
python3.12 -c 'import sys; print(sys.version); sys.exit(sys.version_info[:2] != (3, 12))' ||
    fail "Expected Python 3.12"
uv_version=$(uv --version)
case "$uv_version" in
    "uv 0.12.7"|"uv 0.12.7 "*) ;;
    *) fail "Expected uv 0.12.7, got $uv_version" ;;
esac
echo "Node.js $node_version, $actual, $uv_version"
uv lock --no-cache --check --offline --no-python-downloads --python python3.12
pnpm install --lockfile-only --frozen-lockfile --offline --ignore-scripts
