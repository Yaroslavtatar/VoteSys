# VoteSys (PulseVote)

Минималистичная платформа голосований и фото-галерей для Telegram-канала: вход через бота, сверка голосов, админ-панель `/panel`, фоновое аудио.

## Установка на сервер (Debian/Ubuntu, RHEL-семейство, systemd)

```bash
git clone https://github.com/Yaroslavtatar/VoteSys.git && cd VoteSys
sudo ./install.sh
```

или без клонирования:

```bash
curl -fsSL https://raw.githubusercontent.com/Yaroslavtatar/VoteSys/main/install.sh | sudo bash
```

Интерактивный установщик ставит git, ffmpeg, nginx и certbot (Node.js 22+ должен быть уже установлен: скрипт его не устанавливает и не меняет), создаёт пользователя `votesys`, собирает сайт, спрашивает токен бота, пароль админа, Telegram ID админов и домен (nginx + HTTPS от Let's Encrypt) и запускает systemd-службу `votesys`.

| Команда | Что делает |
| --- | --- |
| `sudo ./install.sh` | меню |
| `sudo ./install.sh install` | полная установка |
| `sudo ./install.sh update` | бэкап → `git pull` → сборка → перезапуск (при ошибке откат) |
| `sudo ./install.sh configure` | бот, админы, пароль, домен, порт |
| `sudo ./install.sh bot \| admins \| password \| domain \| port` | одна настройка |
| `sudo ./install.sh start \| stop \| restart \| status \| logs` | управление |
| `sudo ./install.sh backup \| uninstall` | бэкап / удаление |

Неинтерактивно: `sudo VOTESYS_DOMAIN=vote.example.com VOTESYS_EMAIL=me@example.com VOTESYS_BOT_TOKEN=... ./install.sh --yes install` (полный список переменных — в шапке `install.sh`).

Данные (SQLite и загрузки) лежат в `/opt/votesys/data`, бэкапы — в `/var/backups/votesys`. Вход через Telegram использует Secure-cookie, поэтому для реального сайта нужен HTTPS (домен).

## Оптимизация медиа

- Загрузки в админке автоматически конвертируются в WebP (до 2000 px, без EXIF/GPS) и получают миниатюру `*.thumb.webp`; WAV перекодируется в MP3 (если есть ffmpeg).
- Галерея грузит лёгкие миниатюры, полноразмерное фото — только в просмотре.
- `/media` и `/assets` отдаются с `Cache-Control: immutable`.
- `npm run optimize:media` — идемпотентно пережимает уже существующие изображения (`src/assets`, `public/assets`, `data/uploads`) и создаёт миниатюры; `update` запускает его автоматически.

## Разработка

```bash
npm install
npm run dev      # сервер + Vite на :3000
npm run build && npm start
```
