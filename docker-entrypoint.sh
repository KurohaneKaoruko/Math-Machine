#!/bin/sh
set -eu

exec node /app/dist/src/cli/main.js web \
  --host "${MATH_MACHINE_WEB_HOST:-0.0.0.0}" \
  --port "${MATH_MACHINE_WEB_PORT:-8787}" \
  --data-root "${MATH_MACHINE_DATA_ROOT:-/data}"
