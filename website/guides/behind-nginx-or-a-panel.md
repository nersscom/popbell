---
title: Run an AI chatbot behind nginx: reverse proxy settings
description: How to run Popbell on a server where nginx, Caddy or a panel already handles HTTPS, with a complete nginx configuration and steps to check it.
group: start
order: 2
updated: 2026-12-23
---
Start Popbell with `--behind-proxy`. It then leaves ports 80 and 443 to your web server and listens on `127.0.0.1:8787`, where only programs on the same machine can reach it. In nginx, forward a subdomain to that address and turn off buffering, because answers are sent as they are written.

## Start Popbell without its own certificate

Choose a subdomain, such as `popbell.example.com`, and create an A record pointing to your server. Then run:

```sh
git clone https://github.com/nersscom/popbell.git
cd popbell
./start.sh --behind-proxy https://popbell.example.com
```

If another program is already using port 8787, the script says so and stops. Add `--port 9000` and use 9000 instead of 8787 in the rest of this guide.

When it finishes, the script prints “The server runs, but https://popbell.example.com does not lead here yet.” followed by a link. That is expected, because nginx doesn't know about Popbell yet. Keep that link, because it opens the page where you set your password.

## Forward the subdomain in nginx

Get a certificate for the subdomain the same way you do for your other websites. Then add this `server` block with your own domain name and certificate paths:

```nginx
server {
    listen 443 ssl;
    server_name popbell.example.com;
    ssl_certificate     /etc/ssl/popbell.example.com.pem;
    ssl_certificate_key /etc/ssl/popbell.example.com.key;

    # Uploaded files can have up to 10 MB.
    client_max_body_size 11m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # nginx passes on this header as a visitor wrote it, so clear it.
        proxy_set_header X-Forwarded-Host "";
        proxy_buffering off;
        proxy_read_timeout 120s;
    }
}
```

Test and reload nginx with `sudo nginx -t && sudo systemctl reload nginx`. Now open the link from earlier. If you no longer have it, `./start.sh status` prints it again.

If you run Caddy instead, this is all you need:

```caddy
popbell.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```

## In a hosting panel

In 1Panel, Baota (宝塔) and similar panels, create a website for the subdomain and request its certificate. Add a reverse proxy pointing to `http://127.0.0.1:8787` and leave caching off. Then open the nginx configuration the panel generated and compare its `location` block to the one above. Add any missing lines without repeating lines that are already there.

If the panel's web server runs in a container with its own network, `127.0.0.1` points to that container and you will get a 502. Put it on the same Docker network as Popbell and set the target to `http://popbell:8787`.

## Check whether visitors get what you expect

Open the console at the public address and go to “Channels › Server”. The “Deployment check” catches common proxy mistakes and shows the line to add. You want to see “Rate limits count each visitor separately” and “Answers arrive word by word”.

| What you see | Cause |
|---|---|
| 502 | nginx doesn't reach Popbell. See with `./start.sh status` whether it runs, and compare the port. With SELinux, as on CentOS, also run `setsebool -P httpd_can_network_connect 1` |
| The answer appears all at once after a long wait | `proxy_buffering off;` is missing, or a CDN holds the answer back |
| A few visitors are told that they ask too fast | The address of the visitor doesn't arrive, so everybody counts as one person. Check the `X-Forwarded-For` line |
| 413 when you upload a file | `client_max_body_size` is missing or too small |

## With Cloudflare or another CDN in front

With a CDN, there are now two proxies in front of Popbell. Set `POPBELL_TRUST_PROXY=2` in the `.env` file in Popbell's folder and run `./start.sh` again. Turn off caching for the subdomain. Then restrict ports 80 and 443 on your server so only the CDN can connect to them; otherwise anyone who knows your server's address can bypass the CDN, fake a visitor address and get around the [limits per visitor](stop-abuse-and-limit-costs.html). Cloudflare publishes [its address ranges](https://www.cloudflare.com/ips/).

## What doesn't work

Popbell needs a full domain or subdomain to itself. The script refuses an address with a path, such as `https://example.com/chat`. The website that shows the chat can live at any other address.

We only provide ready-made configurations for nginx and Caddy. With Apache or another proxy, three things matter: forward answers without buffering, forward the visitor's address, and forward the host name and protocol the visitor used. The [deployment guide](https://github.com/nersscom/popbell/blob/main/docs/DEPLOY.md#reverse-proxy) explains each one.

Once the console opens, [add the chat to your website](add-ai-chat-to-your-website.html).
