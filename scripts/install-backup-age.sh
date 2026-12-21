#!/usr/bin/env bash
set -euo pipefail
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
cd "$work"
curl --fail --silent --show-error --location --retry 2 \
  https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz \
  --output age.tar.gz
printf '%s  %s\n' '63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd' age.tar.gz | sha256sum --check
tar -xzf age.tar.gz
install -d "$RUNNER_TEMP/backup-bin"
install -m 0755 age/age age/age-keygen "$RUNNER_TEMP/backup-bin/"
echo "$RUNNER_TEMP/backup-bin" >> "$GITHUB_PATH"
