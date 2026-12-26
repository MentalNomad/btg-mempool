#!/usr/bin/env bash
set -euo pipefail

network=${BTG_NETWORK:-regtest}
case "$network" in
  regtest) suffix=; database=btg_mempool ;;
  mainnet) suffix=-mainnet; database=btg_mempool_mainnet ;;
  testnet|notarynet) suffix=-$network; database=btg_mempool_$network ;;
  *) exit 2 ;;
esac
run=${BTG_RUN_DIR:-/tmp/btg-mempool-run$suffix}
name=btg-mempool-mariadb$suffix
volume=${BTG_DATABASE_VOLUME:-$name-data}
image=mariadb@sha256:d1891ede5a559f1086f55053bb8cc1569b0298338c4d72d71725a7f74f6ba620

umask 077
mkdir -p -- "$run"
for secret in database-password database-root-password; do
  if [[ ! -s $run/$secret ]]; then
    openssl rand -hex 32 > "$run/$secret"
  fi
done
docker run --detach --name "$name" --network host \
  --mount "type=volume,source=$volume,target=/var/lib/mysql" \
  --mount "type=bind,source=$run/database-password,target=/run/btg-db-password,readonly" \
  --mount "type=bind,source=$run/database-root-password,target=/run/btg-db-root-password,readonly" \
  --env "MARIADB_DATABASE=$database" --env MARIADB_USER=btg_mempool \
  --env MARIADB_PASSWORD_FILE=/run/btg-db-password \
  --env MARIADB_ROOT_PASSWORD_FILE=/run/btg-db-root-password \
  --env MARIADB_ROOT_HOST=localhost \
  --health-cmd='healthcheck.sh --connect --innodb_initialized' \
  --health-interval=5s --health-timeout=4s --health-retries=12 \
  "$image" --bind-address=127.0.0.1 --port="${BTG_DATABASE_PORT:-13316}" --innodb-buffer-pool-size=128M
