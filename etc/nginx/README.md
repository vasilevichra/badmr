# nginx-конфиги прода (box)

Копия конфигов nginx с сервера — на сервере сами файлы живут в
`/etc/nginx/sites-available/` и `/etc/nginx/conf.d/`, в `sites-enabled/`
на них симлинки. При переезде сервера восстановление по этому каталогу.

## Состав

| Файл | На сервере | Что делает |
|---|---|---|
| `sites-available/badmr.ru` | symlink из `sites-enabled/` | основной домен: 443 → node :3000; 80-й default_server ловит прочие имена |
| `sites-available/m.badmr.ru` | symlink из `sites-enabled/` | зеркало для отладки мобильной вёрстки: 80 → 301 https; 443 → тот же node c `Host $host` (по нему приложение включает `phone`) |
| `conf.d/badmr-redirect.conf` | `/etc/nginx/conf.d/` (подхватывается сам) | `http://badmr.ru` → 301 https |

## Восстановление

```sh
sudo ln -snf /home/r/badmr/etc/nginx/sites-available/badmr.ru /etc/nginx/sites-enabled/badmr.ru
sudo ln -snf /home/r/badmr/etc/nginx/sites-available/m.badmr.ru /etc/nginx/sites-enabled/m.badmr.ru
sudo cp /home/r/badmr/etc/nginx/conf.d/badmr-redirect.conf /etc/nginx/conf.d/
sudo nginx -t && sudo systemctl reload nginx
```

## Сертификаты

- `badmr.ru` — certbot (`/etc/letsencrypt/live/badmr.ru/`), продление его cron'ом.
- `m.badmr.ru` — **acme.sh** (TLS-ALPN челлендж на 443: 80-й порт на пути
  раньше закрывал роутер). Выпуск от root, пути постоянные —
  `/etc/nginx/ssl/m.badmr.ru/`, продление root-cron'ом acme.sh (4 раза в
  сутки, при выпуске nginx на секунды останавливается pre/post-hook'ами).

## Зависимости со стороны приложения

- `proxy_set_header Host $host` в зеркале — по Host `Common.device()`
  отдаёт мобильную вёрстку.
- `proxy_set_header X-Forwarded-Proto $scheme` в обоих блоках + `proxy: true`
  в session (`app.ts`) — иначе подавляется secure-кука `Domain=.badmr.ru`
  (общая сессия основного домена и зеркала).
