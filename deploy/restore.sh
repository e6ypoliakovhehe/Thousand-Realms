#!/usr/bin/env bash
# Восстановление мира из копии базы: после смерти сервера или если базу нужно вернуть назад.
# Запуск (от root):  bash /opt/thousandrealms/deploy/restore.sh /root/thegame-20261005-120000.db.gz
# Подходит и сжатая копия из Telegram (.db.gz), и копия из data/backups (.db).
# Сначала копия проверяется кодом игры: открывается каждый замок, исполняются события мира.
# Плохая копия не ставится, игра не останавливается. Нынешняя база перед заменой сохраняется в
# data/pre-restore/, и если игра с новой базой не поднялась, она возвращается на место.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/thousandrealms}"
APP_USER="${APP_USER:-thegame}"
WORK=""
trap '[ -n "$WORK" ] && rm -rf "$WORK"; true' EXIT

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mОшибка: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "запустите от root: sudo bash $0 <файл копии>"
[ $# -eq 1 ] || fail "укажите файл копии: bash $0 /root/thegame-20261005-120000.db.gz"
COPY=$(realpath "$1") || fail "нет файла $1"
[ -f "$COPY" ] || fail "нет файла $COPY"
cd "$APP_DIR"
[ -f .env ] || fail "нет $APP_DIR/.env: сначала поставьте игру (deploy/install.sh)"

DB=$(grep -E '^DB_PATH=' .env | tail -1 | cut -d= -f2- || true)
DB="${DB:-data/thegame.db}"

say "Проверка копии (игра пока работает)"
WORK=$(mktemp -d)
case "$COPY" in
  *.gz) gunzip -c "$COPY" > "$WORK/restore.db" || fail "не удалось распаковать $COPY" ;;
  *) cp "$COPY" "$WORK/restore.db" ;;
esac
node tools/upgrade-check.ts "$WORK/restore.db" .env || fail "код игры не справился с этой копией. Ничего не заменено, игра работает как была"

healthy() {
  for _ in $(seq 1 30); do
    curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

say "Замена базы"
systemctl stop thousandrealms
SAVE="data/pre-restore/$(date -u +%Y%m%d-%H%M%S)"
mkdir -p "$SAVE" "$(dirname "$DB")"
for f in "$DB" "$DB-wal" "$DB-shm"; do
  if [ -f "$f" ]; then mv "$f" "$SAVE/"; fi
done
[ -n "$(ls -A "$SAVE")" ] && echo "Прежняя база отложена в $APP_DIR/$SAVE" || rmdir "$SAVE"
cp "$WORK/restore.db" "$DB"
chown -R "$APP_USER:$APP_USER" data
systemctl start thousandrealms

if healthy; then
  echo
  echo "Готово: игра работает на копии $(basename "$COPY")."
  echo "Всё, что игроки сделали после этой копии, потеряно; им достаточно открыть игру заново."
  exit 0
fi

say "Игра с этой копией не поднялась — возвращаю прежнюю базу"
journalctl -u thousandrealms -n 40 --no-pager || true
systemctl stop thousandrealms
rm -f "$DB" "$DB-wal" "$DB-shm"
if [ -d "$SAVE" ]; then
  for f in "$SAVE"/*; do mv "$f" "$(dirname "$DB")/"; done
  rmdir "$SAVE"
fi
chown -R "$APP_USER:$APP_USER" data
systemctl start thousandrealms
healthy && echo "Прежняя база на месте, игра работает." || echo "Игра не отвечает и с прежней базой: смотрите journalctl -u thousandrealms."
exit 1
