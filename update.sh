#!/bin/bash
set -euo pipefail

git pull
npm install

# Load VDS production env (e.g. NEXT_PUBLIC_SITE_URL) AFTER npm install so devDependencies
# are installed while build-time static/ISR routes still bake canonical production URLs.
if [ -r /etc/denizenm-meta/env ]; then
  set -a
  # shellcheck disable=SC1091
  . /etc/denizenm-meta/env
  set +a
fi

# `npm run build` automatically runs `prebuild` (`npm run sync-meta`) before `next build`.
npm run build

# Pre-compress immutable static assets for Nginx brotli_static / gzip_static when available.
if [ -d .next/static ]; then
  if command -v brotli >/dev/null 2>&1; then
    find .next/static -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.json' \) -exec brotli -f -k -q 11 {} +
  fi
  if command -v gzip >/dev/null 2>&1; then
    find .next/static -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.json' \) -exec gzip -f -k -9 {} +
  fi
fi

# Preserve service user (`denizenm`) and Nginx (`www-data`) permissions under strict VDS umask (0027).
if [ "$(id -u)" -eq 0 ] && id -u denizenm >/dev/null 2>&1; then
  chgrp -R denizenm .next node_modules public
  chmod -R g+rX .next node_modules public
  chgrp denizenm package.json next.config.mjs 2>/dev/null || true
  chmod g+r package.json next.config.mjs 2>/dev/null || true
  chown -R denizenm:denizenm cache public/data
  chmod 700 cache
  chmod -R go-rwx cache
  if [ -d .next/server/route-cache ]; then
    chown -R denizenm:denizenm .next/server/route-cache
  fi
  # Nginx (`www-data`, not in `denizenm` group) serves `.next/static` and `public/` directly.
  chmod a+rx .next
  chmod -R a+rX .next/static public
fi
