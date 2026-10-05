#!/usr/bin/env bash
# Обновление игры на боевом сервере до последней версии из main.
# Запуск (от root):  bash /opt/thousandrealms/deploy/update.sh
# Сначала новая версия репетирует на копии базы, пока игра работает: открывает каждый замок и
# исполняет все события мира. Не справилась — обновление отменяется, игра не останавливалась.
# Потом сервер останавливается на несколько секунд, база копируется целиком. Если новая версия
# не поднялась за 30 секунд, возвращаются прежний код и прежняя база.
set -euo pipefail

# git меняет этот файл посреди обновления: bash читает скрипт по ходу, поэтому работает копия.
if [ "${TR_UPDATE_COPY:-}" != 1 ]; then
  copy=$(mktemp)
  cp "$0" "$copy"
  TR_UPDATE_COPY=1 exec bash "$copy" "$@"
fi
CHECK=""
trap 'rm -f "$0"; [ -n "$CHECK" ] && rm -rf "$CHECK"; true' EXIT

APP_DIR="${APP_DIR:-/opt/thousandrealms}"
APP_USER=thegame
KEEP=5

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mОшибка: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "запустите от root: sudo bash $0"
cd "$APP_DIR"

say "Что нового"
git fetch -q origin main
OLD=$(git rev-parse HEAD)
NEW=$(git rev-parse origin/main)
if [ "$OLD" = "$NEW" ]; then
  echo "Обновлений нет: стоит $(git log -1 --format='%h %s')."
  exit 0
fi
git log --format='  %h %s' "$OLD..$NEW"

DB=$(grep -E '^DB_PATH=' .env | tail -1 | cut -d= -f2- || true)
DB="${DB:-data/thegame.db}"

say "Репетиция на копии базы (игра пока работает)"
CHECK=$(mktemp -d)
git archive "$NEW" | tar -x -C "$CHECK"
node "$CHECK/tools/upgrade-check.ts" "$DB" .env || fail "новая версия не справилась с копией базы. Обновление отменено, игра работает на прежней версии, данные не тронуты"
SAVE="data/pre-update"
mkdir -p "$SAVE"
STAMP="$(date -u +%Y%m%d-%H%M%S)-${OLD:0:7}"

healthy() {
  for _ in $(seq 1 30); do
    curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

say "Остановка и копия базы"
systemctl stop thousandrealms
# After a clean stop the write-ahead log is folded into the database file; copy whatever is left anyway.
for f in "$DB" "$DB-wal" "$DB-shm"; do
  if [ -f "$f" ]; then cp -a "$f" "$SAVE/$STAMP-$(basename "$f")"; fi
done
echo "Копия: $SAVE/$STAMP-$(basename "$DB")"

say "Новый код"
git merge -q --ff-only "$NEW" || { systemctl start thousandrealms; fail "в папке игры есть ручные правки; обновление отменено, игра запущена как была"; }
install -m 644 deploy/thousandrealms.service /etc/systemd/system/thousandrealms.service
systemctl daemon-reload
chown -R "$APP_USER:$APP_USER" data
systemctl start thousandrealms

if healthy; then
  # Old copies go; the newest few stay.
  ls -1t "$SAVE"/*-"$(basename "$DB")" 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
    rm -f "$old" "$old-wal" "$old-shm"
  done
  echo
  echo "Готово: $(git log -1 --format='%h %s')"
  exit 0
fi

say "Новая версия не поднялась — возвращаю прежнюю"
journalctl -u thousandrealms -n 40 --no-pager || true
systemctl stop thousandrealms
git reset -q --hard "$OLD"
rm -f "$DB-wal" "$DB-shm"
for f in "$DB" "$DB-wal" "$DB-shm"; do
  if [ -f "$SAVE/$STAMP-$(basename "$f")" ]; then cp -a "$SAVE/$STAMP-$(basename "$f")" "$f"; fi
done
chown -R "$APP_USER:$APP_USER" data
install -m 644 deploy/thousandrealms.service /etc/systemd/system/thousandrealms.service
systemctl daemon-reload
systemctl start thousandrealms
healthy && echo "Прежняя версия работает: $(git log -1 --format='%h %s')." || echo "Прежняя версия тоже не отвечает: смотрите journalctl -u thousandrealms."
exit 1
