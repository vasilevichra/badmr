# badmr.ru — основной домен
# 80-й порт: редирект на https — в conf.d/badmr-redirect.conf
server {
	listen 443 ssl;
	server_name badmr.ru;

	ssl_certificate /etc/letsencrypt/live/badmr.ru/fullchain.pem; # managed by Certbot
	ssl_certificate_key /etc/letsencrypt/live/badmr.ru/privkey.pem; # managed by Certbot
	include /etc/letsencrypt/options-ssl-nginx.conf;
	ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem; # managed by Certbot
	server_tokens off;

	proxy_set_header X-Forwarded-For $remote_addr;
	proxy_set_header X-Forwarded-Proto $scheme;

	location / {
	    proxy_pass http://localhost:3000/;
	}
}

# default_server на 80-м: ловит все прочие имена (и прямой заход по IP)
server {
	listen 80 default_server;
	listen [::]:80 default_server;
	server_name _;

	location / {
	    proxy_pass http://localhost:3000/;
	}
}
