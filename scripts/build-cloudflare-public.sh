#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p public
# Explicit allowlist. Public driver forms plus authenticated staff mobile UI.
# Do not publish other admin, test, backup or source folders.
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
  # Authenticated staff application only. No admin tools, test/demo, or source files.
  portal/index.html
  mobile-management/index.html
  mobile-management/vehicle-management.html
  mobile-management/vehicle-schema.mjs
  mobile-management/vehicle-reader.mjs
  mobile-management/vehicle-ui-map.mjs
  mobile-management/vehicle-groups.mjs
  mobile-management/vehicle-schedule-view.mjs
  mobile-management/vehicle-schedule-rules.mjs
  mobile-management/driver-admin-client.mjs
  mobile-management/driver-form-schema.mjs
  mobile-management/license-camera-popup.html
  mobile-management/vehicle-document-camera-popup.html
)
for file in "${files[@]}"; do
  test -f "$file"
  mkdir -p "public/$(dirname "$file")"
  cp -- "$file" "public/$file"
done
# The legacy staff-system home and unrelated admin apps remain on GitHub Pages.
# Adapt only the new Cloudflare staff copies; never change existing public forms.
for file in public/mobile-management/index.html public/mobile-management/vehicle-management.html; do
  sed -i 's|href="../"|href="https://happysugar-system.github.io/gf-ledger/"|g' "$file"
done
# A direct portal visit defaults to the authenticated mobile home; explicit return routes are unchanged.
sed -i 's#window.location.replace(staffReturn||"\.\./")#window.location.replace(staffReturn||"../mobile-management/")#g' public/portal/index.html
sed -i 's|href="../?staff_login_preview=1"|href="../mobile-management/"|g; s|href="../"|href="../mobile-management/"|g; s|href="../company-admin/|href="https://happysugar-system.github.io/gf-ledger/company-admin/|g; s|href="../line-reception-admin.html|href="https://happysugar-system.github.io/gf-ledger/line-reception-admin.html|g' public/portal/index.html

printf 'GOLDFIRST public assets: %s\n' "${#files[@]}"
printf '%s\n' "${files[@]}"
