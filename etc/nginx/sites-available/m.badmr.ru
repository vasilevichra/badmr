# m.badmr.ru — отладочное зеркало: тот же node, сервер всегда отдаёт
# мобильную вёрстку (приложение решает по Host, поэтому прокидываем его)
server {
    listen 80;
    listen [::]:80;
    server_name m.badmr.ru;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name m.badmr.ru;

    # сертификат выпускает acme.sh (TLS-ALPN челлендж: 80-й порт до certbot
    # не доходил), ставится --install-cert'ом и продлевается root-cron'ом
    ssl_certificate /etc/nginx/ssl/m.badmr.ru/fullchain.cer;
    ssl_certificate_key /etc/nginx/ssl/m.badmr.ru/m.badmr.ru.key;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    server_tokens off;

    location / {
        proxy_pass http://localhost:3000/;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
