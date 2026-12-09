#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"

fix_public_data_perms() {
  if [ "$(id -u)" -eq 0 ] && id -u denizenm >/dev/null 2>&1 && [ -d public/data ]; then
    chown -R denizenm:denizenm public/data
    chmod -R a+rX public/data
  fi
}

# Fetch first so network failures exit before touching live `public/data/*.json` files.
# Then restore generated data files overwritten by live reloads or prior builds so `git pull`
# never aborts with a local-changes conflict on build artifacts, while preserving permissions on ERR.
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git fetch origin
  trap fix_public_data_perms ERR
  git checkout -- \
    public/data/changelog.json \
    public/data/denizen-meta.json \
    public/data/meta-index.json \
    public/data/search-suggestions.json 2>/dev/null || true
  git pull --ff-only
  fix_public_data_perms
  trap - ERR
else
  git pull
fi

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
  mkdir -p cache public/data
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

  # Restart running service and flush Nginx HTML/API proxy cache so clients never receive
  # stale HTML referencing old `.next/static` chunk hashes removed by `next build`.
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet denizenm-meta.service; then
    systemctl restart denizenm-meta.service
    for cache_dir in /var/cache/nginx/denizenm /var/cache/nginx/denizenm_q; do
      if [ -d "$cache_dir" ]; then
        find "$cache_dir" -mindepth 1 -delete 2>/dev/null || true
      fi
    done
    if systemctl is-active --quiet nginx.service; then
      systemctl reload nginx.service
    fi
  fi
fi
