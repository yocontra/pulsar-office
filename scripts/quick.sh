#!/bin/zsh
# Fast look: web-only build, then the named views. usage: quick.sh <out> <views>
cd "${0:A:h}/.." && bunx vite build --config web/vite.config.ts --logLevel error && bun scripts/capture-views.ts --out "$1" --views "$2" ${3:-}
