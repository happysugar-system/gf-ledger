#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p public/mobile-management
for file in index.html vehicle-reader.mjs vehicle-schema.mjs vehicle-ocr-review.mjs vehicle-save-request.mjs vehicle-create-request.mjs; do
  cp -- "mobile-management/$file" "public/mobile-management/$file"
done
printf '%s\n' '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/mobile-management/">' > public/index.html

mkdir -p public/portal
cp -- portal/index.html public/portal/index.html
if test -f icon.png; then cp -- icon.png public/icon.png; fi
