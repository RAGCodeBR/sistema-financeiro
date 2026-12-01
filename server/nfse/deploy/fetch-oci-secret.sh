#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${FINCORE_FISCAL_SECRET_OCID:?Configure the OCI secret OCID}"
if [[ "$FINCORE_FISCAL_SECRET_OCID" != ocid1.vaultsecret.* ]]; then
  echo "Invalid OCI secret OCID" >&2
  exit 1
fi

runtime_dir=/run/fincore-nfse
target_file="$runtime_dir/fiscal.env"
temp_file="$(mktemp "$runtime_dir/fiscal.env.XXXXXX")"
trap 'rm -f -- "$temp_file"' EXIT

oci secrets secret-bundle get --auth instance_principal \
  --secret-id "$FINCORE_FISCAL_SECRET_OCID" \
  --stage CURRENT \
  --query 'data."secret-bundle-content".content' --raw-output \
  | base64 --decode > "$temp_file"

test -s "$temp_file"
chown 1000:1000 "$temp_file"
chmod 0400 "$temp_file"
mv -fT -- "$temp_file" "$target_file"
