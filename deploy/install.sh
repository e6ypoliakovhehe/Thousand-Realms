#!/usr/bin/env bash
# Первая установка игры на чистый сервер с Ubuntu 22.04 или 24.04.
# Запуск (от root):  bash install.sh
# Скрипт можно запускать повторно: что уже сделано, он не ломает, а .env не трогает.
# Пошаговая инструкция для владельца — docs/deploy.md.
set -euo pipefail

REPO_SSH="git@github.com:e6ypoliakovhehe/ThousandRealms.git"
APP_DIR=/opt/thousandrealms
APP_USER=thegame
KEY=/root/.ssh/thousandrealms_deploy
NODE_MAJOR=22

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mОшибка: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "запустите от root: sudo bash install.sh"
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || fail "нужна Ubuntu 22.04 или 24.04, а здесь ${PRETTY_NAME:-неизвестная система}"

say "Домен игры"
DOMAIN="${DOMAIN:-}"
if [ -z "$DOMAIN" ]; then
  read -r -p "Домен, по которому будет открываться игра (например, play.thousandrealms.com): " DOMAIN
fi
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || fail "это не похоже на домен: $DOMAIN"

say "Пакеты системы"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg git ufw openssl sqlite3 debian-keyring debian-archive-keyring apt-transport-https

say "Node.js $NODE_MAJOR"
if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)'; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y -q nodejs
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' \
  || fail "нужен Node.js 22.18 или новее, а стоит $(node --version)"
echo "Node.js $(node --version)"

say "Caddy (HTTPS)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi

say "Пользователь $APP_USER"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"

say "Ключ для чтения репозитория"
if [ ! -f "$KEY" ]; then
  mkdir -p /root/.ssh && chmod 700 /root/.ssh
  ssh-keygen -t ed25519 -N '' -C "thousandrealms-server" -f "$KEY" >/dev/null
fi
if ! grep -q "thousandrealms_deploy" /root/.ssh/config 2>/dev/null; then
  cat >> /root/.ssh/config <<CONF
Host github.com
  IdentityFile $KEY
  IdentitiesOnly yes
CONF
fi
grep -q '^github.com ' /root/.ssh/known_hosts 2>/dev/null || ssh-keyscan -t ed25519 github.com >> /root/.ssh/known_hosts 2>/dev/null
until git ls-remote "$REPO_SSH" HEAD >/dev/null 2>&1; do
  echo
  echo "Сервер пока не может читать репозиторий. Добавьте ему ключ:"
  echo "  1. Откройте https://github.com/e6ypoliakovhehe/ThousandRealms/settings/keys/new"
  echo "  2. Title: server. Key: строка ниже целиком. Галочку «Allow write access» НЕ ставьте."
  echo
  cat "$KEY.pub"
  echo
  read -r -p "Нажмите Enter, когда ключ добавлен... " _
done

say "Код игры в $APP_DIR"
if [ ! -d "$APP_DIR/.git" ]; then
  git clone --branch main "$REPO_SSH" "$APP_DIR"
else
  git -C "$APP_DIR" fetch -q origin main && git -C "$APP_DIR" merge -q --ff-only origin/main
fi
mkdir -p "$APP_DIR/data/backups"
chown -R "$APP_USER:$APP_USER" "$APP_DIR/data"

say "Настройки (.env)"
ENV="$APP_DIR/.env"
if [ ! -f "$ENV" ]; then
  echo "Вставьте токен бота от @BotFather. Его не будет видно на экране; он сохранится только в $ENV."
  read -r -s -p "BOT_TOKEN: " BOT_TOKEN; echo
  [[ "$BOT_TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]] || fail "это не похоже на токен бота"
  echo "Ваш номер в Telegram (узнать: напишите /start боту @userinfobot). Бот будет присылать вам"
  echo "копии базы и писать о сбоях. Enter — пропустить, можно добавить потом (docs/deploy.md)."
  read -r -p "OWNER_TELEGRAM_ID: " OWNER_ID
  [[ -z "$OWNER_ID" || "$OWNER_ID" =~ ^[0-9]{3,15}$ ]] || fail "номер в Telegram — это только цифры"
  umask 077
  cat > "$ENV" <<CONF
# Создано install.sh $(date -u +%Y-%m-%d). Этот файл не попадает ни в репозиторий, ни в чат.
PORT=3000
HOST=127.0.0.1
TRUST_PROXY=1
DEV_AUTH=0
APP_URL=https://$DOMAIN
BOT_TOKEN=$BOT_TOKEN
OWNER_TELEGRAM_ID=$OWNER_ID
SESSION_SECRET=$(openssl rand -hex 32)
DB_PATH=data/thegame.db
BACKUP_EVERY_HOURS=6
BACKUP_KEEP=28
BACKUP_DIR=data/backups
CONF
  unset BOT_TOKEN
else
  echo "$ENV уже есть — оставляю как есть."
fi
chown root:"$APP_USER" "$ENV"
chmod 640 "$ENV"

say "Служба игры"
install -m 644 "$APP_DIR/deploy/thousandrealms.service" /etc/systemd/system/thousandrealms.service
systemctl daemon-reload
systemctl enable --now thousandrealms
systemctl restart thousandrealms

say "Caddy для $DOMAIN"
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
sed "s/^DOMAIN {/$DOMAIN {/" "$APP_DIR/deploy/Caddyfile.template" > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl enable --now caddy
systemctl reload caddy

say "Брандмауэр: открыты только SSH, 80 и 443"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

say "Проверка"
for _ in $(seq 1 30); do
  curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS http://127.0.0.1:3000/api/health >/dev/null || { journalctl -u thousandrealms -n 40 --no-pager; fail "игра не отвечает"; }
echo "Игра запущена на сервере."
for _ in $(seq 1 60); do
  curl -fsS "https://$DOMAIN/api/health" >/dev/null 2>&1 && break
  sleep 2
done
if curl -fsS "https://$DOMAIN/api/health" >/dev/null 2>&1; then
  echo "Готово: https://$DOMAIN открывается по HTTPS."
else
  echo "Игра работает, но https://$DOMAIN пока не открывается."
  echo "Проверьте, что домен указывает на адрес этого сервера (запись A), и подождите несколько минут:"
  echo "сертификат выпускается сам, как только домен смотрит сюда."
fi
