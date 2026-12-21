#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p public
# Explicit allowlist. Do not publish admin, test, backup or source folders.
files=(
  vehicle-request.html
  driver-mypage.html
  driver-mypage-goldfirst.html
  company-mypage/index.html
  accident-management/index.html
  company-mypage/member-apply.html
  company-mypage/member-vehicles.html
  vehicle-request-complete.html
  replacement-car-request.html
  accident-report.html
  wrecker-request.html
  return-request.html
  insurance-form.html
  insurance-request.html
  insurance-status-check.html
  return-example-{1,2,3,4,5,6,7,8}.jpg
)
for file in "${files[@]}"; do
  test -f "$file"
  mkdir -p "public/$(dirname "$file")"
  cp -- "$file" "public/$file"
done
# No internal index or admin pages are copied.

printf 'GOLDFIRST public assets: %s\n' "${#files[@]}"
printf '%s\n' "${files[@]}"
