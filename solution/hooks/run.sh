#!/bin/sh
# Runs one hook event. Without Node the plugin cannot work: say so once, at session start, and never block anything.
event="$1"
if ! command -v node >/dev/null 2>&1; then
  if [ "$event" = "SessionStart" ]; then
    cat >/dev/null
    printf '%s' '{"systemMessage":"never-say-it-twice is inactive: it needs Node.js 18 or later on PATH."}'
  fi
  exit 0
fi
exec node "$(dirname "$0")/../lib/hook.mjs" "$event"
