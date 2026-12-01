#!/usr/bin/env bash
# =============================================================================
#  VoteSys / PulseVote — интерактивный установщик
#
#  Установка, обновление, запуск и настройка (бот, пароль админа, домен + HTTPS).
#  Поддерживаются Debian/Ubuntu (apt) и RHEL-семейство (dnf/yum) с systemd.
#
#  Запуск:
#     sudo ./install.sh                  # интерактивное меню
#     sudo ./install.sh install          # полная установка
#     sudo ./install.sh update           # обновление (с бэкапом и откатом при ошибке)
#     sudo ./install.sh configure        # бот, пароль, Telegram ID админов, домен
#     sudo ./install.sh bot|password|domain|port
#     sudo ./install.sh start|stop|restart|status|logs|backup|uninstall
#
#  Без клонирования репозитория:
#     curl -fsSL https://raw.githubusercontent.com/Yaroslavtatar/VoteSys/main/install.sh | sudo bash
#
#  Переменные окружения (для неинтерактивного режима, флаг --yes):
#     VOTESYS_DIR        каталог установки          (по умолчанию /opt/votesys)
#     VOTESYS_REPO       git-адрес репозитория      (по умолчанию GitHub Yaroslavtatar/VoteSys)
#     VOTESYS_BRANCH     ветка                      (по умолчанию main)
#     VOTESYS_DOMAIN     домен (включает nginx)     (пусто = без домена)
#     VOTESYS_EMAIL      e-mail для Let's Encrypt   (пусто = без HTTPS)
#     VOTESYS_BOT_TOKEN  токен бота от @BotFather
#     VOTESYS_ADMIN_PASSWORD   пароль админ-панели (пусто = сгенерировать)
#     VOTESYS_ADMIN_IDS  Telegram ID админов через запятую
#     VOTESYS_PORT       порт приложения            (по умолчанию 3000)
# =============================================================================
set -Eeuo pipefail

APP_NAME="votesys"
SERVICE="${APP_NAME}.service"
APP_USER="${APP_NAME}"
APP_DIR="${VOTESYS_DIR:-/opt/votesys}"
REPO_URL="${VOTESYS_REPO:-https://github.com/Yaroslavtatar/VoteSys.git}"
BRANCH="${VOTESYS_BRANCH:-main}"
BACKUP_DIR="/var/backups/${APP_NAME}"
UNIT_FILE="/etc/systemd/system/${SERVICE}"
NGINX_CONF="/etc/nginx/conf.d/${APP_NAME}.conf"
MIN_NODE_MAJOR=22

ASSUME_YES=0
INTERACTIVE=0
PKG=""

# ------------------------------- вывод ---------------------------------------
if [[ -t 1 ]]; then
  C_RED=$'\033[31m'; C_GRN=$'\033[32m'; C_YEL=$'\033[33m'; C_BLU=$'\033[34m'; C_DIM=$'\033[2m'; C_BLD=$'\033[1m'; C_OFF=$'\033[0m'
else
  C_RED=""; C_GRN=""; C_YEL=""; C_BLU=""; C_DIM=""; C_BLD=""; C_OFF=""
fi
info() { printf '%s➜%s %s\n' "$C_BLU" "$C_OFF" "$*"; }
ok()   { printf '%s✓%s %s\n' "$C_GRN" "$C_OFF" "$*"; }
warn() { printf '%s!%s %s\n' "$C_YEL" "$C_OFF" "$*" >&2; }
err()  { printf '%s✗%s %s\n' "$C_RED" "$C_OFF" "$*" >&2; }
die()  { err "$*"; exit 1; }
step() { printf '\n%s== %s ==%s\n' "$C_BLD" "$*" "$C_OFF"; }

on_error() {
  local code=$? line=$1
  err "Ошибка на строке ${line} (код ${code}). Установка прервана; повторный запуск безопасен."
  exit "$code"
}
trap 'on_error $LINENO' ERR

# ------------------------------- ввод ----------------------------------------
detect_tty() {
  if [[ "$ASSUME_YES" == "1" ]]; then INTERACTIVE=0; return; fi
  if [[ -t 0 ]] || { [[ -r /dev/tty ]] && { : </dev/tty; } 2>/dev/null; }; then INTERACTIVE=1; else INTERACTIVE=0; fi
}

# Чтение с терминала даже если скрипт запущен через `curl | bash`
_read() { # _read [read-flags...] varname
  if [[ -t 0 ]]; then read -r "$@"; else read -r "$@" </dev/tty; fi
}

# ask VAR "Вопрос" "по умолчанию"
ask() {
  local __var=$1 prompt=$2 def=${3:-} ans=""
  if [[ "$INTERACTIVE" != "1" ]]; then printf -v "$__var" '%s' "$def"; return; fi
  if [[ -n "$def" ]]; then printf '%s [%s]: ' "$prompt" "$def"; else printf '%s: ' "$prompt"; fi
  _read ans
  printf -v "$__var" '%s' "${ans:-$def}"
}

# ask_secret VAR "Вопрос"  (ввод скрыт)
ask_secret() {
  local __var=$1 prompt=$2 ans=""
  if [[ "$INTERACTIVE" != "1" ]]; then printf -v "$__var" '%s' ""; return; fi
  printf '%s: ' "$prompt"
  _read -s ans
  printf '\n'
  printf -v "$__var" '%s' "$ans"
}

# ask_yn "Вопрос" y|n  -> код возврата 0 = да
ask_yn() {
  local prompt=$1 def=${2:-y} ans="" hint="Y/n"
  [[ "$def" == "n" ]] && hint="y/N"
  if [[ "$INTERACTIVE" != "1" ]]; then [[ "$def" == "y" ]]; return; fi
  printf '%s [%s]: ' "$prompt" "$hint"
  _read ans
  ans=${ans:-$def}
  [[ "$ans" =~ ^[YyДд] ]]
}

# ------------------------------- валидация -----------------------------------
valid_domain()   { [[ "$1" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]]; }
valid_port()     { [[ "$1" =~ ^[0-9]+$ ]] && (( $1 >= 1 && $1 <= 65535 )); }
valid_token()    { [[ "$1" =~ ^[0-9]{6,12}:[A-Za-z0-9_-]{30,}$ ]]; }
valid_ids()      { [[ "$1" =~ ^[0-9]+(,[0-9]+)*$ ]]; }
valid_email()    { [[ "$1" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[A-Za-z]{2,}$ ]]; }
valid_password() { [[ ${#1} -ge 8 && ${#1} -le 128 && "$1" != *"'"* && "$1" != *$'\n'* ]]; }

random_password() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 20 || true; }
random_hex()      { openssl rand -hex 32 2>/dev/null || LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 64 || true; }

# ------------------------------- система -------------------------------------
need_root() {
  if [[ $EUID -ne 0 ]]; then
    if [[ -f "${BASH_SOURCE[0]:-}" ]] && command -v sudo >/dev/null 2>&1; then
      info "Нужны права root — перезапускаю через sudo"
      exec sudo -E bash "${BASH_SOURCE[0]}" "$@"
    fi
    die "Запустите от root: sudo ./install.sh"
  fi
}

detect_pkg() {
  if command -v apt-get >/dev/null 2>&1; then PKG=apt
  elif command -v dnf >/dev/null 2>&1; then PKG=dnf
  elif command -v yum >/dev/null 2>&1; then PKG=yum
  else die "Не найден apt-get/dnf/yum: поддерживаются только Debian/Ubuntu и RHEL-семейство"; fi
  command -v systemctl >/dev/null 2>&1 || die "Нужен systemd (systemctl не найден)"
}

pkg_installed() {
  case "$PKG" in
    apt) [[ "$(dpkg-query -W -f='${Status}' "$1" 2>/dev/null)" == "install ok installed" ]] ;;
    *)   rpm -q "$1" >/dev/null 2>&1 ;;
  esac
}

# Любой apt-get install пытается достроить чужие «зависшие» пакеты (например DKMS-модули),
# и из-за них падает даже установка уже имеющихся пакетов. Поэтому проверяем dpkg заранее.
dpkg_healthy() {
  [[ "$PKG" == "apt" ]] || return 0
  local bad
  bad=$(dpkg --audit 2>/dev/null || true)
  [[ -z "$bad" ]] && return 0
  err "Менеджер пакетов dpkg в нерабочем состоянии, установка пакетов невозможна:"
  printf '%s\n' "$bad" | sed 's/^/    /' >&2
  cat >&2 <<'EOT'
  Сначала почините систему, затем повторите ./install.sh:
    sudo dpkg --configure -a
  Если падает сборка DKMS-модуля с ошибкой про /var/crash/*.crash:
    sudo rm -f /var/crash/*.crash && sudo dpkg --configure -a
  Если проблемный пакет вам не нужен, удалите его: sudo apt-get purge <пакет>
EOT
  return 1
}

# Ставит только недостающие пакеты; если всё уже есть, пакетный менеджер не вызывается вообще.
pkg_install() {
  local opts=() pkgs=() missing=() a
  for a in "$@"; do
    if [[ "$a" == --* ]]; then opts+=("$a"); else pkgs+=("$a"); fi
  done
  for a in "${pkgs[@]}"; do pkg_installed "$a" || missing+=("$a"); done
  (( ${#missing[@]} )) || return 0
  dpkg_healthy || return 1
  case "$PKG" in
    apt)
      if [[ -z "${APT_UPDATED:-}" ]]; then DEBIAN_FRONTEND=noninteractive apt-get update -y || true; APT_UPDATED=1; fi
      DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}" ;;
    dnf) dnf install -y ${opts[@]+"${opts[@]}"} "${missing[@]}" ;;
    yum) yum install -y ${opts[@]+"${opts[@]}"} "${missing[@]}" ;;
  esac
}

node_major() { command -v node >/dev/null 2>&1 && node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

install_dependencies() {
  step "Системные зависимости"
  case "$PKG" in
    apt) pkg_install ca-certificates curl git openssl build-essential python3 make g++ gnupg || die "Не удалось установить базовые пакеты" ;;
    *)   pkg_install ca-certificates curl git openssl gcc-c++ make python3 tar gzip || die "Не удалось установить базовые пакеты" ;;
  esac
  ok "Базовые пакеты на месте"

  # ffmpeg нужен только для сжатия WAV → MP3; приложение работает и без него
  if ! command -v ffmpeg >/dev/null 2>&1; then
    if pkg_install ffmpeg >/dev/null 2>&1; then ok "ffmpeg установлен"
    else warn "ffmpeg недоступен в репозиториях — WAV-файлы не будут сжиматься (не критично)"; fi
  fi

  if (( $(node_major) < MIN_NODE_MAJOR )); then
    if command -v node >/dev/null 2>&1; then
      warn "Найден Node.js $(node -v) ($(command -v node)), но нужен >= ${MIN_NODE_MAJOR} (better-sqlite3 13, vite 8)."
      ask_yn "Установить Node.js ${MIN_NODE_MAJOR}.x системно? Старый не удаляется" y \
        || die "Нужен Node.js >= ${MIN_NODE_MAJOR}. Обновите его и запустите установку снова"
    else
      info "Node.js не найден в PATH пользователя root (${PATH})."
      info "Если он стоит через nvm/в домашнем каталоге, root и служба его не видят: нужен системный Node.js."
    fi
    info "Устанавливаю Node.js ${MIN_NODE_MAJOR}.x (NodeSource)"
    local tmp; tmp=$(mktemp)
    if [[ "$PKG" == "apt" ]]; then
      curl -fsSL "https://deb.nodesource.com/setup_${MIN_NODE_MAJOR}.x" -o "$tmp"
    else
      curl -fsSL "https://rpm.nodesource.com/setup_${MIN_NODE_MAJOR}.x" -o "$tmp"
    fi
    bash "$tmp"; rm -f "$tmp"
    pkg_install nodejs || die "Не удалось установить Node.js"
  fi
  (( $(node_major) >= MIN_NODE_MAJOR )) || die "Нужен Node.js >= ${MIN_NODE_MAJOR}, найден $(node -v 2>/dev/null || echo 'отсутствует')"
  ok "Node.js $(node -v), npm $(npm -v)"
}

ensure_user() {
  if ! id -u "$APP_USER" >/dev/null 2>&1; then
    useradd --system --home-dir "$APP_DIR" --no-create-home --shell /usr/sbin/nologin "$APP_USER"
    ok "Создан системный пользователь ${APP_USER}"
  fi
  mkdir -p "$APP_DIR"
  chown "$APP_USER":"$APP_USER" "$APP_DIR"
}

# Команда от имени пользователя приложения (git/npm не должны работать под root)
run_app() {
  # Кэш npm держим внутри домашнего каталога пользователя службы, независимо от окружения вызвавшего
  ( cd "$APP_DIR" && runuser -u "$APP_USER" -- env -u NPM_CONFIG_CACHE -u npm_config_cache \
      HOME="$APP_DIR/.home" npm_config_cache="$APP_DIR/.home/.npm" npm_config_update_notifier=false "$@" )
}

# ------------------------------- .env ----------------------------------------
ENV_FILE() { printf '%s/.env' "$APP_DIR"; }

env_get() {
  local f; f=$(ENV_FILE)
  [[ -f "$f" ]] || return 0
  sed -n -e "s/^$1='\(.*\)'\$/\1/p" -e "s/^$1=\"\(.*\)\"\$/\1/p" -e "s/^$1=\([^'\"]*\)\$/\1/p" "$f" | tail -n1
}

env_set() { # env_set KEY VALUE  (значения не должны содержать ' и перевод строки)
  local key=$1 val=$2 f tmp; f=$(ENV_FILE)
  [[ "$val" != *"'"* && "$val" != *$'\n'* ]] || die "Значение ${key} содержит недопустимые символы (' или перевод строки)"
  touch "$f"
  tmp=$(mktemp)
  grep -v -E "^${key}=" "$f" >"$tmp" || true
  printf "%s='%s'\n" "$key" "$val" >>"$tmp"
  cat "$tmp" >"$f"; rm -f "$tmp"
  chown "$APP_USER":"$APP_USER" "$f"; chmod 600 "$f"
}

env_unset() {
  local f tmp; f=$(ENV_FILE)
  [[ -f "$f" ]] || return 0
  tmp=$(mktemp); grep -v -E "^$1=" "$f" >"$tmp" || true; cat "$tmp" >"$f"; rm -f "$tmp"
}

ensure_base_env() {
  [[ -n "$(env_get SESSION_SECRET)" ]] || env_set SESSION_SECRET "$(random_hex)"  # иначе сессии слетают при каждом рестарте
  [[ -n "$(env_get PORT)" ]] || env_set PORT "${VOTESYS_PORT:-3000}"
  [[ -n "$(env_get HOST)" ]] || env_set HOST "127.0.0.1"
}

# ------------------------------- код и сборка --------------------------------
fetch_code() {
  step "Код приложения"
  mkdir -p "$APP_DIR"; chown "$APP_USER":"$APP_USER" "$APP_DIR"
  if [[ -d "$APP_DIR/.git" ]]; then
    ok "Репозиторий уже есть в ${APP_DIR}"
    return
  fi
  if [[ -n "$(find "$APP_DIR" -mindepth 1 -maxdepth 1 ! -name .env ! -name .home -print -quit)" ]]; then
    die "Каталог ${APP_DIR} не пуст и не является git-репозиторием. Укажите другой: VOTESYS_DIR=/path"
  fi
  mkdir -p "$APP_DIR/.home"; chown "$APP_USER":"$APP_USER" "$APP_DIR/.home"
  # клонируем во временный подкаталог, чтобы не конфликтовать с уже созданным .env
  local tmp="$APP_DIR/.clone"
  rm -rf "$tmp"
  run_app git clone --branch "$BRANCH" "$REPO_URL" "$tmp" || die "Не удалось клонировать ${REPO_URL} (ветка ${BRANCH})"
  ( shopt -s dotglob; mv "$tmp"/* "$APP_DIR"/ ) || die "Не удалось переместить файлы в ${APP_DIR}"
  rmdir "$tmp" 2>/dev/null || rm -rf "$tmp"
  ok "Репозиторий склонирован (ветка ${BRANCH})"
}

build_app() {
  step "Сборка"
  mkdir -p "$APP_DIR/.home" "$APP_DIR/data"
  chown -R "$APP_USER":"$APP_USER" "$APP_DIR/.home" "$APP_DIR/data"
  # Старые версии репозитория содержали в git чужой data/app.db-wal — без app.db он бесполезен
  if [[ ! -f "$APP_DIR/data/app.db" && -f "$APP_DIR/data/app.db-wal" ]]; then rm -f "$APP_DIR/data/app.db-wal"; fi
  info "Устанавливаю npm-зависимости (включая сборку better-sqlite3 и sharp)"
  run_app npm install --no-audit --no-fund --no-package-lock || return 1
  info "Собираю фронтенд"
  run_app npm run build || return 1
  info "Оптимизирую медиафайлы (сжатие + миниатюры)"
  run_app npm run optimize:media || warn "Оптимизация медиа завершилась с ошибками — сайт продолжит работать"
  ok "Сборка завершена"
}

current_commit() { ( cd "$APP_DIR" && runuser -u "$APP_USER" -- git rev-parse --short HEAD 2>/dev/null ) || echo "?"; }

# ------------------------------- systemd -------------------------------------
render_unit() {
  cat <<EOF
[Unit]
Description=VoteSys / PulseVote (Telegram voting site + bot)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
ExecStart=${APP_DIR}/node_modules/.bin/tsx server.ts
Restart=always
RestartSec=3
# Изоляция
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=${APP_DIR}

[Install]
WantedBy=multi-user.target
EOF
}

install_service() {
  render_unit >"$UNIT_FILE"
  systemctl daemon-reload
  systemctl enable "$SERVICE" >/dev/null 2>&1
  ok "Служба ${SERVICE} установлена"
}

svc_start()   { systemctl start "$SERVICE"; }
svc_stop()    { systemctl stop "$SERVICE" 2>/dev/null || true; }
svc_restart() { systemctl restart "$SERVICE"; }

wait_healthy() {
  local port; port=$(env_get PORT); port=${port:-3000}
  local host; host=$(env_get HOST); host=${host:-127.0.0.1}; [[ "$host" == "0.0.0.0" ]] && host=127.0.0.1
  for _ in $(seq 1 30); do
    if curl -fsS -o /dev/null "http://${host}:${port}/api/auth/me" 2>/dev/null; then ok "Сайт отвечает на ${host}:${port}"; return 0; fi
    sleep 1
  done
  warn "Сайт не ответил за 30 секунд. Смотрите логи: ./install.sh logs"
  return 1
}

# ------------------------------- бэкап ---------------------------------------
do_backup() {
  [[ -d "$APP_DIR/data" ]] || { warn "Нет каталога data — бэкапить нечего"; return 0; }
  mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
  local file
  file="${BACKUP_DIR}/${APP_NAME}-$(date +%Y%m%d-%H%M%S).tar.gz"
  local items=(data); [[ -f "$APP_DIR/.env" ]] && items+=(.env)
  tar -czf "$file" -C "$APP_DIR" "${items[@]}"
  chmod 600 "$file"
  ls -1t "$BACKUP_DIR"/${APP_NAME}-*.tar.gz 2>/dev/null | tail -n +11 | xargs -r rm -f
  ok "Бэкап: ${file}"
}

# ------------------------------- настройка -----------------------------------
tg_get_me() { # печатает username бота или ничего
  curl -fsS --max-time 10 "https://api.telegram.org/bot$1/getMe" 2>/dev/null | sed -n 's/.*"username":"\([^"]*\)".*/\1/p'
}

configure_bot() {
  step "Telegram-бот"
  local cur token="${VOTESYS_BOT_TOKEN:-}" uname=""
  cur=$(env_get TELEGRAM_BOT_TOKEN)
  if [[ -z "$token" ]]; then
    echo "Создайте бота у @BotFather (/newbot) и вставьте токен вида 123456789:AA..."
    [[ -n "$cur" ]] && echo "${C_DIM}Токен уже задан. Оставьте поле пустым, чтобы не менять.${C_OFF}"
    ask_secret token "Токен бота"
  fi
  if [[ -z "$token" ]]; then
    [[ -n "$cur" ]] && { ok "Токен бота без изменений"; return 0; }
    warn "Токен не задан — вход через Telegram работать не будет. Позже: ./install.sh bot"
    return 0
  fi
  valid_token "$token" || { err "Токен выглядит некорректно (ожидается 123456789:AA...)"; return 1; }
  info "Проверяю токен через Telegram API"
  uname=$(tg_get_me "$token" || true)
  if [[ -n "$uname" ]]; then
    ok "Бот найден: @${uname}"
  else
    warn "Не удалось проверить токен (неверный токен или нет доступа к api.telegram.org)"
    ask_yn "Всё равно сохранить?" n || return 1
  fi
  env_set TELEGRAM_BOT_TOKEN "$token"
  [[ -n "$uname" ]] && env_set TELEGRAM_BOT_USERNAME "$uname"
  ok "Токен бота сохранён"
}

configure_admin_ids() {
  local cur ids="${VOTESYS_ADMIN_IDS:-}"
  cur=$(env_get ADMIN_TELEGRAM_IDS)
  if [[ -z "$ids" ]]; then
    echo "Telegram ID администраторов (числа через запятую). Узнать свой ID: бот @userinfobot."
    echo "${C_DIM}Только эти аккаунты смогут войти в админ-панель. Пусто = первый вошедший привяжется как владелец.${C_OFF}"
    ask ids "ADMIN_TELEGRAM_IDS" "$cur"
  fi
  ids=${ids// /}
  if [[ -z "$ids" ]]; then env_unset ADMIN_TELEGRAM_IDS; warn "Список админов пуст"; return 0; fi
  valid_ids "$ids" || { err "ID должны быть числами через запятую"; return 1; }
  env_set ADMIN_TELEGRAM_IDS "$ids"
  ok "Админы: ${ids}"
}

GENERATED_PASSWORD=""
configure_password() {
  step "Пароль админ-панели"
  local pass="${VOTESYS_ADMIN_PASSWORD:-}" pass2=""
  if [[ -z "$pass" && "$INTERACTIVE" == "1" ]]; then
    echo "Пароль для входа в /panel (минимум 8 символов, без символа '). Пусто = сгенерировать."
    ask_secret pass "Новый пароль"
    if [[ -n "$pass" ]]; then ask_secret pass2 "Повторите пароль"; [[ "$pass" == "$pass2" ]] || { err "Пароли не совпадают"; return 1; }; fi
  fi
  if [[ -z "$pass" ]]; then
    if [[ -n "$(env_get ADMIN_PASSWORD)" && "$INTERACTIVE" == "1" ]]; then
      ask_yn "Пароль уже задан. Сгенерировать новый?" n || { ok "Пароль без изменений"; return 0; }
    fi
    pass=$(random_password); GENERATED_PASSWORD=$pass
  fi
  valid_password "$pass" || { err "Пароль: 8–128 символов, без ' и переводов строки"; return 1; }
  env_set ADMIN_PASSWORD "$pass"
  ok "Пароль админ-панели сохранён"
  if [[ -n "$GENERATED_PASSWORD" ]]; then
    printf '\n  %sСгенерированный пароль админа: %s%s%s  ← запишите, он больше не покажется\n' "$C_BLD" "$C_GRN" "$GENERATED_PASSWORD" "$C_OFF"
  fi
}

configure_port() {
  local cur port="${VOTESYS_PORT:-}"; cur=$(env_get PORT); cur=${cur:-3000}
  [[ -n "$port" ]] || ask port "Порт приложения (внутренний)" "$cur"
  valid_port "$port" || { err "Некорректный порт"; return 1; }
  env_set PORT "$port"; ok "Порт: ${port}"
}

render_nginx() { # render_nginx domain port
  cat <<EOF
# Управляется install.sh — certbot добавит сюда HTTPS-блок
server {
    listen 80;
    listen [::]:80;
    server_name $1;

    client_max_body_size 30m;

    gzip on;
    gzip_vary on;
    gzip_comp_level 5;
    gzip_types text/css application/javascript application/json image/svg+xml text/plain;

    location / {
        proxy_pass http://127.0.0.1:$2;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 60s;
    }
}
EOF
}

public_ip() { curl -fsS --max-time 6 https://api.ipify.org 2>/dev/null || true; }

configure_domain() {
  step "Домен и HTTPS"
  local cur domain="${VOTESYS_DOMAIN-__ask__}" email="${VOTESYS_EMAIL:-}" port
  cur=$(env_get APP_URL); cur=${cur#http://}; cur=${cur#https://}; cur=${cur%%/*}
  [[ "$cur" == "MY_APP_URL" ]] && cur=""
  port=$(env_get PORT); port=${port:-3000}

  if [[ "$domain" == "__ask__" ]]; then
    echo "Вход через Telegram использует Secure-cookie, поэтому на реальном сервере нужен HTTPS (домен)."
    echo "${C_DIM}Домен должен указывать A/AAAA-записью на этот сервер. Пусто = без домена (только localhost).${C_OFF}"
    ask domain "Домен (например vote.example.com)" "$cur"
  fi

  if [[ -z "$domain" ]]; then
    env_unset APP_URL
    env_set HOST "0.0.0.0"
    warn "Домен не задан: сайт слушает 0.0.0.0:${port} по HTTP. Без HTTPS авторизация в браузере работать не будет"
    warn "(кроме localhost). Для проверки используйте SSH-туннель: ssh -L ${port}:localhost:${port} user@server"
    return 0
  fi
  valid_domain "$domain" || { err "Некорректный домен: ${domain}"; return 1; }

  local ip rec
  ip=$(public_ip); rec=$(getent ahostsv4 "$domain" 2>/dev/null | awk 'NR==1{print $1}')
  if [[ -n "$ip" && -n "$rec" && "$ip" != "$rec" ]]; then
    warn "DNS ${domain} → ${rec}, а IP этого сервера ${ip}. Let's Encrypt, скорее всего, не выдаст сертификат."
    ask_yn "Продолжить всё равно?" n || return 1
  elif [[ -z "$rec" ]]; then
    warn "Домен ${domain} пока не резолвится."
    ask_yn "Продолжить всё равно?" n || return 1
  fi

  info "Устанавливаю nginx и certbot"
  if [[ "$PKG" == "apt" ]]; then
    pkg_install nginx certbot python3-certbot-nginx || { err "Не удалось установить nginx/certbot"; return 1; }
  else
    pkg_install nginx certbot python3-certbot-nginx || pkg_install nginx certbot python3-certbot-nginx --enablerepo=epel \
      || { err "Не удалось установить nginx/certbot (для RHEL нужен репозиторий EPEL)"; return 1; }
  fi

  render_nginx "$domain" "$port" >"$NGINX_CONF"
  # Приложение слушает только localhost — снаружи доступно лишь через nginx
  env_set HOST "127.0.0.1"
  env_set APP_URL "http://${domain}"
  nginx -t
  systemctl enable --now nginx >/dev/null 2>&1 || true
  systemctl reload nginx
  ok "nginx проксирует ${domain} → 127.0.0.1:${port}"

  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ok "ufw: открыты 80 и 443"
  fi

  if ! command -v certbot >/dev/null 2>&1; then warn "certbot недоступен — HTTPS не настроен"; return 0; fi
  if [[ -z "$email" ]]; then ask email "E-mail для Let's Encrypt (пусто = пропустить HTTPS)" "$(env_get LETSENCRYPT_EMAIL)"; fi
  if [[ -z "$email" ]]; then warn "HTTPS пропущен. Позже: ./install.sh domain"; return 0; fi
  valid_email "$email" || { err "Некорректный e-mail"; return 1; }
  env_set LETSENCRYPT_EMAIL "$email"
  info "Запрашиваю сертификат Let's Encrypt"
  if certbot --nginx -d "$domain" -m "$email" --agree-tos --no-eff-email --redirect --reinstall -n; then
    env_set APP_URL "https://${domain}"
    ok "HTTPS включён: https://${domain}"
  else
    warn "Сертификат не выпущен (проверьте DNS и порты 80/443). Сайт доступен по http://${domain}; повторите: ./install.sh domain"
  fi
}

# ------------------------------- сценарии ------------------------------------
installed() { [[ -d "$APP_DIR/.git" && -f "$UNIT_FILE" ]]; }

show_summary() {
  local url port; port=$(env_get PORT); port=${port:-3000}
  url=$(env_get APP_URL); [[ -n "$url" ]] || url="http://localhost:${port}"
  printf '\n%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n' "$C_GRN" "$C_OFF"
  printf '%s  Готово!%s\n' "$C_BLD" "$C_OFF"
  printf '  Сайт:        %s\n' "$url"
  printf '  Админ-панель: %s/panel\n' "$url"
  printf '  Каталог:     %s   (версия %s)\n' "$APP_DIR" "$(current_commit)"
  printf '  Управление:  ./install.sh status | logs | restart | update | configure\n'
  [[ -n "$GENERATED_PASSWORD" ]] && printf '  Пароль админа: %s%s%s\n' "$C_BLD" "$GENERATED_PASSWORD" "$C_OFF"
  printf '%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n' "$C_GRN" "$C_OFF"
}

cmd_install() {
  detect_pkg
  if installed; then
    warn "VoteSys уже установлен в ${APP_DIR}."
    ask_yn "Выполнить обновление вместо установки?" y && { cmd_update; return; }
    ask_yn "Продолжить повторную установку/настройку?" n || return 0
  fi
  install_dependencies
  ensure_user
  fetch_code
  ensure_base_env
  configure_port
  configure_bot || warn "Бот не настроен — повторите: ./install.sh bot"
  configure_admin_ids || true
  configure_password || { warn "Пароль не задан, генерирую"; VOTESYS_ADMIN_PASSWORD="" ; INTERACTIVE=0 configure_password; }
  configure_domain || warn "Домен не настроен — повторите: ./install.sh domain"
  build_app
  step "Запуск"
  install_service
  svc_restart
  wait_healthy || true
  show_summary
}

rollback_to() {
  local old=$1
  warn "Откатываюсь на предыдущую версию ${old}"
  run_app git reset --hard "$old" || true
  run_app npm install --no-audit --no-fund --no-package-lock || true
  run_app npm run build || true
  svc_start || true
}

cmd_update() {
  detect_pkg
  installed || die "VoteSys не установлен. Сначала: ./install.sh install"
  step "Обновление"
  local old new
  old=$(cd "$APP_DIR" && runuser -u "$APP_USER" -- git rev-parse HEAD)

  info "Останавливаю службу (чтобы база корректно закрылась) и делаю бэкап"
  svc_stop
  do_backup

  # Старые версии держали data/app.db-wal в git — он не должен мешать git pull
  if ( cd "$APP_DIR" && runuser -u "$APP_USER" -- git ls-files --error-unmatch data/app.db-wal >/dev/null 2>&1 ); then
    run_app git rm --cached -q data/app.db-wal || true
  fi
  if ! ( cd "$APP_DIR" && runuser -u "$APP_USER" -- git diff --quiet HEAD -- ); then
    warn "В ${APP_DIR} есть локальные изменения отслеживаемых файлов"
    if ask_yn "Сохранить их в git stash и продолжить?" y; then
      run_app git stash push -m "install.sh $(date +%F-%H%M%S)"
    else
      svc_start; die "Обновление отменено"
    fi
  fi

  if ! { run_app git fetch --prune origin "$BRANCH" && run_app git checkout "$BRANCH" && run_app git pull --ff-only origin "$BRANCH"; }; then
    warn "Не удалось получить обновления"; svc_start; die "git pull завершился с ошибкой"
  fi
  new=$(cd "$APP_DIR" && runuser -u "$APP_USER" -- git rev-parse HEAD)

  if [[ "$old" == "$new" ]]; then ok "Уже последняя версия (${new:0:7})"; else ok "Код обновлён ${old:0:7} → ${new:0:7}"; fi

  ensure_base_env
  if ! ( build_app ); then
    err "Сборка не удалась"
    rollback_to "$old"
    die "Обновление откатено. Данные не затронуты (бэкап в ${BACKUP_DIR})"
  fi
  install_service
  svc_restart
  if ! wait_healthy; then
    err "Новая версия не запустилась"
    rollback_to "$old"; svc_restart || true
    die "Обновление откатено. Подробности: ./install.sh logs"
  fi
  show_summary
}

cmd_configure() {
  detect_pkg
  [[ -d "$APP_DIR/.git" ]] || die "VoteSys не установлен. Сначала: ./install.sh install"
  ensure_user
  ensure_base_env
  local changed=0
  if [[ "$INTERACTIVE" == "1" ]]; then
    while true; do
      echo
      echo "Что настроить?"
      echo "  1) Telegram-бот (токен)"
      echo "  2) Администраторы (Telegram ID)"
      echo "  3) Пароль админ-панели"
      echo "  4) Домен и HTTPS"
      echo "  5) Порт"
      echo "  0) Готово — применить и перезапустить"
      local c=""; ask c "Выбор" "0"
      case "$c" in
        1) configure_bot && changed=1 || true ;;
        2) configure_admin_ids && changed=1 || true ;;
        3) configure_password && changed=1 || true ;;
        4) configure_domain && changed=1 || true ;;
        5) configure_port && changed=1 || true ;;
        0|"") break ;;
        *) warn "Неизвестный пункт" ;;
      esac
    done
  else
    [[ -n "${VOTESYS_BOT_TOKEN:-}" ]] && configure_bot && changed=1
    [[ -n "${VOTESYS_ADMIN_IDS:-}" ]] && configure_admin_ids && changed=1
    [[ -n "${VOTESYS_ADMIN_PASSWORD:-}" ]] && configure_password && changed=1
    [[ -n "${VOTESYS_PORT:-}" ]] && configure_port && changed=1
    [[ "${VOTESYS_DOMAIN+set}" == "set" ]] && configure_domain && changed=1
  fi
  if [[ "$changed" == "1" ]]; then
    if [[ -f "$UNIT_FILE" ]]; then svc_restart && wait_healthy || true; fi
    [[ -n "$GENERATED_PASSWORD" ]] && printf 'Новый пароль админа: %s%s%s\n' "$C_BLD" "$GENERATED_PASSWORD" "$C_OFF"
  fi
}

# Быстрые одиночные настройки: ./install.sh bot|password|domain|port
cmd_single() {
  detect_pkg
  [[ -d "$APP_DIR/.git" ]] || die "VoteSys не установлен. Сначала: ./install.sh install"
  ensure_user; ensure_base_env
  "$1"
  [[ -f "$UNIT_FILE" ]] && { svc_restart; wait_healthy || true; }
  [[ -n "$GENERATED_PASSWORD" ]] && printf 'Новый пароль админа: %s%s%s\n' "$C_BLD" "$GENERATED_PASSWORD" "$C_OFF"
  return 0
}

cmd_status() {
  local state port url bot
  state=$(systemctl is-active "$SERVICE" 2>/dev/null || true)
  port=$(env_get PORT); port=${port:-3000}
  url=$(env_get APP_URL)
  printf 'Служба:     %s\n' "${state:-не установлена}"
  printf 'Каталог:    %s (версия %s)\n' "$APP_DIR" "$(current_commit)"
  printf 'Адрес:      %s\n' "${url:-http://localhost:${port}}"
  printf 'Порт/хост:  %s / %s\n' "$port" "$(env_get HOST)"
  if [[ -n "$(env_get TELEGRAM_BOT_TOKEN)" ]]; then
    bot=$(tg_get_me "$(env_get TELEGRAM_BOT_TOKEN)" || true)
    if [[ -n "$bot" ]]; then printf 'Бот:        @%s\n' "$bot"; else printf 'Бот:        токен задан, но Telegram API недоступен\n'; fi
  else
    printf 'Бот:        не настроен\n'
  fi
  printf 'Админ ID:   %s\n' "$(env_get ADMIN_TELEGRAM_IDS || true)"
  printf 'Пароль:     %s\n' "$([[ -n "$(env_get ADMIN_PASSWORD)" ]] && echo задан || echo 'не задан (задаётся при первом входе в /panel!)')"
  [[ -f "$NGINX_CONF" ]] && printf 'nginx:      %s\n' "$(systemctl is-active nginx 2>/dev/null || true)"
  [[ -d "$BACKUP_DIR" ]] && printf 'Бэкапы:     %s (%s шт.)\n' "$BACKUP_DIR" "$(ls -1 "$BACKUP_DIR" 2>/dev/null | wc -l)"
  return 0
}

cmd_uninstall() {
  warn "Будут удалены служба и конфигурация nginx."
  ask_yn "Продолжить?" n || return 0
  [[ -d "$APP_DIR/data" ]] && do_backup
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  rm -f "$UNIT_FILE"; systemctl daemon-reload
  if [[ -f "$NGINX_CONF" ]]; then rm -f "$NGINX_CONF"; nginx -t 2>/dev/null && systemctl reload nginx 2>/dev/null || true; fi
  if ask_yn "Удалить ${APP_DIR} вместе с базой и загрузками? (копия сохранена в ${BACKUP_DIR})" n; then
    rm -rf "$APP_DIR"; ok "Каталог удалён"
  fi
  ok "VoteSys удалён"
}

cmd_menu() {
  while true; do
    echo
    printf '%sVoteSys — установщик%s\n' "$C_BLD" "$C_OFF"
    if installed; then printf '%sУстановлено: %s, служба: %s%s\n' "$C_DIM" "$APP_DIR" "$(systemctl is-active "$SERVICE" 2>/dev/null || true)" "$C_OFF"
    else printf '%sНе установлено%s\n' "$C_DIM" "$C_OFF"; fi
    echo "  1) Установить"
    echo "  2) Обновить"
    echo "  3) Настроить (бот, админы, пароль, домен, порт)"
    echo "  4) Запустить / перезапустить"
    echo "  5) Остановить"
    echo "  6) Статус"
    echo "  7) Логи (Ctrl+C — выход)"
    echo "  8) Бэкап базы и загрузок"
    echo "  9) Удалить"
    echo "  0) Выход"
    local c=""; ask c "Выбор" "0"
    case "$c" in
      1) cmd_install ;;
      2) cmd_update ;;
      3) cmd_configure ;;
      4) svc_restart && wait_healthy || true ;;
      5) svc_stop; ok "Остановлено" ;;
      6) cmd_status ;;
      7) journalctl -u "$SERVICE" -n 100 -f --no-pager || true ;;
      8) do_backup ;;
      9) cmd_uninstall ;;
      0|"") return 0 ;;
      *) warn "Неизвестный пункт" ;;
    esac
  done
}

usage() { sed -n '2,24p' "${BASH_SOURCE[0]:-$0}" 2>/dev/null | sed 's/^# \{0,1\}//'; }

main() {
  need_root "$@"
  local args=() a
  for a in "$@"; do
    case "$a" in
      -y|--yes|--non-interactive) ASSUME_YES=1 ;;
      -h|--help|help) usage; return 0 ;;
      *) args+=("$a") ;;
    esac
  done
  set -- "${args[@]+"${args[@]}"}"
  local cmd=${1:-menu}

  detect_tty
  if [[ "$cmd" == "menu" && "$INTERACTIVE" != "1" ]]; then
    err "Нет терминала для меню. Укажите команду: install | update | configure | status | ..."; return 1
  fi

  case "$cmd" in
    menu)      cmd_menu ;;
    install)   cmd_install ;;
    update)    cmd_update ;;
    configure) cmd_configure ;;
    bot)       cmd_single configure_bot ;;
    admins)    cmd_single configure_admin_ids ;;
    password)  cmd_single configure_password ;;
    domain)    cmd_single configure_domain ;;
    port)      cmd_single configure_port ;;
    start)     systemctl start "$SERVICE"; ok "Запущено" ;;
    stop)      svc_stop; ok "Остановлено" ;;
    restart)   svc_restart; wait_healthy || true ;;
    status)    cmd_status ;;
    logs)      journalctl -u "$SERVICE" -n 100 -f --no-pager ;;
    backup)    do_backup ;;
    uninstall) cmd_uninstall ;;
    *) err "Неизвестная команда: ${cmd}"; usage; return 1 ;;
  esac
}

# Не запускаем main, если файл подключён через `source` (для тестов)
if [[ -z "${BASH_SOURCE[0]:-}" || "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
