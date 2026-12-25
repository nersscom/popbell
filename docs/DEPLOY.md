# Deployment guide

English | [中文](DEPLOY.zh.md)

For real use you need a Linux server and a domain. One command installs the service and its certificate. Then open the link it gives you, choose a password, and you can begin.

## Install it with one command

Prepare three things first:

- [Docker](https://docs.docker.com/engine/install/) on the server, with Compose 2.24.4 or newer, at least 1 GB of memory and 2 GB of free disk space.
- An A record of your domain, for example `popbell.example.com`, that points to the public address of the server.
- Ports 80 and 443 open, both in the security group of your cloud provider and in the firewall of the server. For a server in mainland China the domain needs an ICP filing first, or the provider blocks these two ports.

Then run this on the server:

```sh
git clone https://github.com/nersscom/popbell.git && cd popbell
./start.sh popbell.example.com
```

Instead of cloning, you can take the archive from the [releases page](https://github.com/nersscom/popbell/releases). It is already built, so the installation is quicker and downloads less. Save `popbell-<version>.tar.gz` and the file `.sha256` next to it on the server, then check and unpack them. The archive contains one directory called `popbell`:

```sh
sha256sum -c popbell-*.tar.gz.sha256
tar xzf popbell-*.tar.gz && cd popbell
```

It first checks the ports, the disk, the domain and the memory. When a port is taken or the disk is too full, it says what to do and stops before anything has changed. When the domain does not lead to this server yet or memory is short, it tells you and goes on. Then it builds and starts the service, and gets the certificate, which it also renews by itself later on. At the end it prints a link: open it and choose the password of the owner. The link works only once.

In other situations the command is a little different:

| Situation | Command |
|---|---|
| nginx or another web server already runs on the server, also as part of a panel such as Baota (宝塔) or 1Panel | `./start.sh --behind-proxy https://popbell.example.com`, then set up forwarding as in [Reverse proxy](#reverse-proxy) |
| You have no domain yet and want to try it on your own computer | `./start.sh`; with `--demo` it brings a demo website |
| You do not want to install Docker | `./start.sh --no-docker`, see [Without Docker](#without-docker) |
| Your website shows its content only with JavaScript | Add `--browser`, see [Pages that need JavaScript](#pages-that-need-javascript) |
| Port 8787 is taken on this machine | Add `--port 9000` |
| Images or npm packages download very slowly | See [Slow or blocked downloads](#slow-or-blocked-downloads) |

The options are kept in `.env`, so from then on a plain `./start.sh` starts everything the same way. It does not touch other settings and comments that you have written into `.env`. [.env.example](../.env.example) explains every variable. After a change, run `./start.sh` again for it to take effect.

Commands for every day:

```sh
./start.sh status   # whether it runs, and the address of the console
./start.sh logs     # the latest log lines; -f keeps showing new ones
./start.sh stop     # stop it, the data stays
./start.sh backup   # make a backup while it runs
```

## Connect your website

1. Open the link that was printed at the start, choose a password, and add your website with its name and address. Later you sign in at `https://popbell.example.com/admin/`.
2. Read your website under “Knowledge”, or upload files there.
3. Copy the line of code under “Channels”, put it before `</body>` on every page, and press “Check” to see whether it is installed.
4. If your website has a Content-Security-Policy, add `https://popbell.example.com` to `script-src` and `connect-src`.
5. If visitors should be able to talk to a person, switch to “Available” on the “Live support” page. Browsers show notifications only for HTTPS addresses. Without HTTPS, a sound and the title of the tab have to do.

Please note:

- By default only public addresses on ports 80 and 443 are read. A website in a private network or on another port needs `POPBELL_ALLOW_PRIVATE_NETWORK=1`. Set it only if you trust everyone who has an owner account.
- Only the websites listed under “Allowed websites” can use the assistant.
- The content of the demo website is stored under `POPBELL_PUBLIC_URL`, or under `http://localhost:<port>` when that is not set. If you open the demo website at another address, set the variable, or the assistant does not know which page a visitor is on.

## When something is wrong, where to look

| What you see | Where to look |
|---|---|
| The link does not open and the browser keeps waiting | If `./start.sh status` says that it runs, ports 80 and 443 are not open. Check the security group, the firewall and, in mainland China, the ICP filing |
| The browser says that the certificate is not valid, or that there is no secure connection | `./start.sh logs caddy`. Most of the time the A record does not point to this server, or port 80 cannot be reached from outside. Once that is corrected, it tries again by itself |
| 502 | The reverse proxy does not reach the service. See with `./start.sh status` whether it runs, then compare the port it forwards to. On systems with SELinux, such as CentOS, nginx also has to be allowed to open connections: `setsebool -P httpd_can_network_connect 1` |
| The assistant does not appear on the website | Open the console of the browser's developer tools. If it mentions mixed content, the address of the assistant has to be HTTPS. If it mentions Content Security Policy, add the address as in [Connect your website](#connect-your-website). If it mentions origin, add the website to “Allowed websites” |
| Answers take long and then appear all at once | A proxy or CDN is buffering. Add `proxy_buffering off;` in nginx, and switch off caching for this domain at the CDN |
| Messages between staff and visitors arrive late, and connections keep breaking | The same as above. The read timeout of the proxy also has to be longer than 15 seconds |
| Few visitors, but they are often told that they ask too fast | `POPBELL_TRUST_PROXY` does not match the number of proxies, so all visitors count as one person |
| Uploading a file ends with 413 | Add `client_max_body_size 11m;` in nginx |
| The address in the line of code or in invitation links is wrong | `POPBELL_PUBLIC_URL` in `.env` |
| The setup token is said to be wrong | It changes when the service restarts. Run `./start.sh` again and use the new link |
| The build asks for buildx | Install the buildx plugin as [Docker describes](https://docs.docker.com/build/install-buildx/) |
| The service stops right after it has started | `./start.sh logs`. The last lines name the variable that is wrong |
| You have forgotten the password | See [A forgotten password](#a-forgotten-password) |

## Reverse proxy

You do not need this section if you installed with `./start.sh <domain>`: the Caddy that comes with it is set up already.

If a proxy of your own does HTTPS, let it forward the whole domain to `http://127.0.0.1:8787`, and get three things right:

1. **Do not buffer answers.** An answer is sent while it is being written (SSE). The server already sends `X-Accel-Buffering: no`. If a proxy or a CDN buffers all the same, visitors see nothing until the answer is complete. The same is true for conversations with staff: neither side receives the other's messages while they are held back.
2. **Pass on the visitor's address, and set `POPBELL_TRUST_PROXY`.** Its value is the number of proxies in front, and `--behind-proxy` sets it to 1. If it stays at 0, all visitors seem to have the same IP address and share one rate limit. If it is higher than the real number, visitors can forge their IP address. The address list of an [API key](GUIDE.md) also relies on this value: if it is wrong, Popbell compares the address of the proxy instead of that of the AI agent.
3. **Pass on the domain and the protocol that the visitor used.** Otherwise the cookie of the console is not restricted to HTTPS.

Without `start.sh`, set `POPBELL_PUBLIC_URL` as well. As long as it is empty, the server believes any domain name in a request to be its own. In an internal network, a page from outside could then put questions to the assistant through a colleague's browser. The console still asks for a password.

### nginx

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

### Baota, 1Panel and other panels

Create a website in the panel, bind it to `popbell.example.com` and request a certificate. Then add a reverse proxy to it with the target `http://127.0.0.1:8787`, and leave caching off. After saving, open the nginx configuration of this website and compare it with the `location` part above. Add the lines that are missing, and do not repeat those that are there. What the panels look like and what they generate changes from version to version, so go by these lines.

If the proxy itself runs in a container and does not use the network of the host, `127.0.0.1` means that container, and the service cannot be reached there. In this case put both containers into the same Docker network and use `http://popbell:8787` as the target.

### A Caddy of your own

```caddy
popbell.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```

### With a CDN in front

If there is a CDN in front of nginx, change `POPBELL_TRUST_PROXY` to 2. Make sure that the CDN passes on the visitor's address in `X-Forwarded-For`, and that it does not cache this domain.

Then let only the CDN connect to ports 80 and 443 of the server, in the firewall or with `allow` and `deny` in nginx. Cloudflare publishes [its address ranges](https://www.cloudflare.com/ips/). Without this, whoever finds out the server's own address can go past the CDN, send a made-up `X-Forwarded-For` and get around every limit per IP address, including the one for wrong passwords.

Caddy by default does not trust an address that somebody else passes on, so every visitor would have the address of the CDN. Name the address ranges of the CDN with [`trusted_proxies`](https://caddyserver.com/docs/caddyfile/options#trusted-proxies) in its global options. The Caddy that comes with `./start.sh <domain>` does not have this setting, so with a CDN use `--behind-proxy` and a proxy of your own.

### When the proxy is on another machine

With Docker, the service opens its port only to its own machine. Put a proxy on that machine, or write a `docker-compose.override.yml` that binds the port differently. Without Docker, set `POPBELL_HOST` to the address in your private network. In both cases let only the proxy through the firewall, because whoever can go around it can forge IP addresses.

## Upgrade

```sh
./start.sh backup   # a backup first
git pull            # with an archive, see below
./start.sh
```

If you installed from an archive, download the new one and unpack it over the old directory, from the directory above it: `tar xzf popbell-<new version>.tar.gz`. Your `.env`, `data/` and `backups/` are not in the archive, so they stay as they are.

The running service is replaced only after the new version has been built, so it is away for a few seconds. The structure of the database is upgraded at the start. There is no way down again: to go back, restore the backup from before the upgrade together with the old version.

## Backup

```sh
./start.sh backup
```

The service goes on running. You get `backups/<UTC time>/` with everything a restore takes:

- `knowledge.db`: the knowledge base, conversations, leads, messages and accounts of all websites, as one consistent copy.
- `secret`: signs the tokens of visitors and encrypts the API keys that were saved in the console.
- `env`: your `.env`.

It contains personal data of visitors and your keys, so store it safely, and on another machine. The disk needs room for two more copies of the database and another 100 MB. Do not simply copy the database file while the service is writing to it.

Owners can also download a backup under “Account › Backup” in the console. That one is only the database, `popbell-backup-<time>.db`, **without `secret`**, so keep this file from the data directory as well. With Docker, `docker compose cp popbell:/data/secret .` copies it out. To restore it with the commands below, put both files into one folder and rename the database to `knowledge.db`. It does not change after it was created. If it is lost, the data can still be restored, but visitors start new conversations, API keys have to be entered again, and your own server needs the new secret for signed-in visitors if it uses that.

### Restore

This replaces everything that the service has stored since the backup. In the directory of Popbell, stop the service and name your backup:

```sh
./start.sh stop
from=backups/20261223T040506Z   # your backup
```

With Docker, the files go into the volume through standard input:

```sh
docker compose run --rm -T --no-deps --entrypoint sh popbell -c \
  'cd /data && rm -f knowledge.db knowledge.db-wal knowledge.db-shm && umask 077 && cat > knowledge.db' \
  < $from/knowledge.db
docker compose run --rm -T --no-deps --entrypoint sh popbell -c 'umask 077 && cat > /data/secret' < $from/secret
```

Without Docker:

```sh
rm -f data/knowledge.db data/knowledge.db-wal data/knowledge.db-shm
install -m 600 $from/knowledge.db data/knowledge.db
install -m 600 $from/secret data/secret
```

Then start it again with `./start.sh`.

If systemd runs the service under a user of its own, stop and start it with `systemctl`, write `/var/lib/popbell/` instead of `data/`, and add `-o popbell -g popbell` to both `install` commands.

Do not skip deleting the old `-wal` file: if it stays, it damages the restored database. Sign in with the password from the time of the backup. If you have set `POPBELL_SECRET`, there is no file `secret`; the value is in `env`. An older backup also brings back the API keys of that time, even those that were revoked later: look through the page “API keys” afterwards.

### Move to another server

1. On the old server, run `./start.sh stop` and then `./start.sh backup`, which also works while the service is stopped. That way nothing is missing from the backup.
2. On the new server, get Popbell as described under [Install it with one command](#install-it-with-one-command), but do not start it yet. Copy the directory of the backup to `backups/` there, and its file `env` to `.env`.
3. If the domain stays the same, change its A record to the address of the new server.
4. Run `./start.sh` without options. It installs Popbell the way it was on the old server. While the new address of the domain has not reached every part of the internet, it says that there is no certificate yet, and keeps trying by itself.
5. [Restore](#restore) the backup. The websites need no change as long as the domain is the same.

## Uninstall

First take the line of code out of your website. If you may want the data again, make a backup and keep it somewhere else. Then, in the directory of Popbell:

```sh
docker compose down --volumes --rmi local   # deletes the data, the certificate and the image
```

Without Docker, run `./start.sh stop`. If systemd runs the service, use `systemctl disable --now popbell` instead, and delete `/etc/systemd/system/popbell.service`. The data is in `data/`, or in `/var/lib/popbell/` if you have set it up that way.

After that, delete the directory of Popbell. It also contains `.env` with your keys, and `backups/`.

## Several people

As long as you are alone, a password is enough. To work with others, invite them under “Team”: choose a role, send the link that is created, and they choose their own password. Once somebody has joined, everybody signs in with a sign-in name as well. The first account is called `admin`, which you can change under “Team”.

Set `POPBELL_PUBLIC_URL` to the public address first. Without it, invitation links use the address at which you have the console open.

## A forgotten password

- Members of the team: an owner creates a link under “Team” with which they set a new password.
- The first owner, which is the only account that can be recovered this way: write `POPBELL_ADMIN_PASSWORD=` with a new password of at least 10 characters into `.env`, and run `./start.sh`. The account becomes an active owner again and its old sessions end. Nobody else is affected. As long as the line is there, it decides the password, and the console cannot change it. You can delete the line afterwards and run `./start.sh` again: the new password stays. If systemd runs the service, change the file with the settings that it reads, and restart it with `systemctl restart popbell`.

## Notifications in your group chat

When a visitor leaves a lead or a message, or waits for a person, an open console shows it, and it can be announced in a group chat too. Enter the address of the group's bot under “Settings › Notifications”. Bots of WeCom, DingTalk, Feishu, Lark and Slack work as they are. Any other address receives [JSON](API.md#webhook).

- Notifications contain a link to the console only if `POPBELL_PUBLIC_URL` is set.
- When DingTalk or Feishu asks for security settings of the bot, choose the custom keyword (自定义关键词) and enter the name of the website as it is in the console: every notification contains it. Signed requests (加签) are not supported. For an IP allowlist, enter the address from which this server reaches the internet.
- If something cannot be sent, the reason is in the log of the service.

The read timeout of the reverse proxy has to be longer than 15 seconds, or the connections of staff and visitors keep breaking and coming back. The configurations under [Reverse proxy](#reverse-proxy) already take care of that.

### A summary every Monday

The same address gets a summary of last week every Monday: how many questions visitors asked and how many the assistant answered, how many there were the week before, how many leads came in and how many of them nobody has contacted yet, and the question without an answer that was asked most often.

- It covers the seven days before that Monday, counted in UTC, and is sent from 01:00 UTC, at most once a week. If the service was not running then, it follows until the end of Tuesday (UTC). After that, this week is left out. A summary that could not be delivered is not sent again.
- A week without questions and without leads sends nothing.
- It is written in the interface language of the website. If that is left to the visitor's setting, the language of most recent visitors counts.
- The switch “Send a summary every week” is under “Settings › Notifications”. It is on by default and appears there as soon as an address is entered.
- Once the address is saved, “Send one now” sends the last seven days, today included. It says whether the message arrived and, if not, what the other side answered, so it is also the quickest way to test the address.

## Daily limits

You change them under “Settings” in the console. They start again with every UTC day:

- **Token budget per day**: a hard cap on what answers cost. Before every request, the prompt and the longest possible answer are reserved, so parallel questions cannot overshoot it together. When too little is left for one request, the model is no longer called. If the service of the model hangs and does not respond, the tokens it may have used for reasoning by then are counted as well, up to about 5,000 per request. A long outage of the provider therefore uses up part of the budget.
- **Prep token budget per day**: counted apart from the one above, so Prep takes nothing away from the answers to visitors, however much it does. When it is used up, Prep pauses and goes on by itself the next day. Preparing the 6 pages of the demo website completely took about 350,000 tokens, so allow about 600,000 for a small website of 10 pages.
- What an embedding model uses is not counted in either budget. It is little: about the length of each question, and of your content once.
- **Questions per day, whole website**: past this number the model is no longer called. FAQ entries, cached answers and quoted passages continue, and visitors are not refused. Questions are refused only at 10 times the number (at least 1,000), so that nobody can fill the disk.

## Backup models

If the service of your model is down, visitors only get quotes from your pages. To avoid that, choose one or two backups under “AI model” in the console, or use environment variables:

```sh
# The first backup, here DeepSeek
POPBELL_LLM2_BASE_URL=https://api.deepseek.com
POPBELL_LLM2_MODEL=deepseek-flash
POPBELL_LLM2_API_KEY=...

# The second one, here Gemini
POPBELL_LLM3_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
POPBELL_LLM3_MODEL=gemini-3.5-flash-lite
POPBELL_LLM3_API_KEY=...
```

- A backup answers when the model before it reports an error, cannot be reached, does not begin within 8 seconds, or ends without having written anything. An answer that breaks off halfway is not continued by another model; the visitor can ask again.
- After a failure the model is left alone for half a minute. Then one question tries it, while the others still go to the backup. If that fails too, the pause doubles, up to 10 minutes. As soon as it works, it answers all questions again. When you have corrected a key or topped up an account, press “Save and test”: if the test succeeds, the model is used again at once.
- “AI model” in the console shows when the last request failed and why, and the overview reminds you of it. A backup is usually paid for by use, so do not leave the first model broken for long.
- Tokens of a backup count towards the same daily budget.
- Prep does not switch to a backup. It waits until its own model works again. The suggested questions for each page do come from the backup meanwhile, so text of your pages may go to its provider too.
- Questions and the matching passages of your website then go to that provider as well. If your privacy notice names your provider, name the backup too. In the free tier of Gemini, Google may use what you send to improve its products.

## A model for Prep

Prep reads your content and your images, writes answers and checks them. By default it uses the model that answers visitors. To use a stronger one, choose it under “AI model” in the console, or use environment variables:

```sh
# The same provider: only the name of the model. Address and key are those of POPBELL_LLM_*
POPBELL_PREP_MODEL=deepseek-v4-pro

# Another provider: anthropic, or openai (any OpenAI-compatible API, with POPBELL_PREP_BASE_URL)
POPBELL_PREP_PROVIDER=anthropic
POPBELL_PREP_MODEL=claude-opus-5-6
POPBELL_PREP_API_KEY=...
```

Once model settings have been saved in the console, those count. Press “Test” after saving: it also finds out whether the model can read images. Of the two models that [DeepSeek lists](https://api-docs.deepseek.com/quick_start/pricing) (December 23, 2026), `deepseek-flash` can and `deepseek-v4-pro` cannot.

## Pages that need JavaScript

With single-page apps made with React, Vue, Angular and the like, the server returns only an empty shell, and the text appears after scripts have run. By default such pages are not read, and “Knowledge” in the console only says how many there are. To read them, give the server a browser:

1. Install Chrome or Chromium, for example with `apt install chromium` on Debian. The Chromium of Ubuntu is a snap package and does not work here; install the deb package of [Google Chrome](https://www.google.com/chrome/) instead.
2. Set `POPBELL_CHROME=auto` to have it found automatically, or give the full path of the program.
3. Restart the service and read the website again in the console.

With Docker there is nothing to install: run `./start.sh --browser`. It switches to an image that includes Chromium and is several hundred MB larger.

How it works:

- The browser is used only for pages that contain very little text when read the usual way and look like a shell. It opens one page at a time, for at most 15 seconds, with about 1 GB of memory, 250 requests and 40 MB per page, and closes after a minute without work. Usually it takes about 250 MB of memory.
- The browser itself has no network access. The server makes each of its requests and refuses private addresses, as it does when it reads pages itself. WebSocket and WebRTC do not get through. Only GET requests are made, so pages that load their text with POST cannot be read. Images, videos, fonts and frames are not loaded.
- Every page gets a fresh private context that is not signed in anywhere. It is deleted afterwards and leaves no files.
- When visitors open pages that are not known yet, the browser is used at most 10 times an hour for each website.
- Addresses that differ only after the `#`, such as `/#/about`, count as the same page.

The scripts of the website run on your server, so the sandbox of the browser has to work. If the log says that it cannot start:

- Do not run the service as root.
- Allow user namespaces. Since Ubuntu 23.10, only programs with an AppArmor profile may use them; Chrome from the official deb package has one. Do not set `RestrictNamespaces=` in a systemd service.
- In Docker it takes `seccomp:unconfined`, which `docker-compose.browser.yml` already contains.
- Use `POPBELL_CHROME_NO_SANDBOX=1` only if none of this is possible and the whole service is isolated in a container or virtual machine of its own. The sandbox is never switched off by itself.

## Read content from other addresses

A help centre or documentation is often on another domain. Accept it when “Prep” suggests it, or add its address, such as `https://help.example.com`, to `behavior.sources` in the settings of the website through the admin API. From then on it is read together with the website, and answers can link to it. robots.txt is respected there as well. The widget does not run there, and questions from there are still refused. If the widget should work there too, add the address to “Allowed websites”.

## Memory and disk

512 MB of memory are enough to run it. For uploading or reading Office files, PDFs or images, 1 GB is better. Files are read one at a time in a process of their own, which takes up to about 400 MB for a while and gives them back. With the browser, plan for 2 GB.

## Slow or blocked downloads

The build downloads the images of Node and Caddy from Docker Hub and, when it starts from the source code, npm packages too. If that is very slow, use addresses that you can reach:

```sh
./start.sh popbell.example.com --mirror mirror.example.com --npm-registry https://npm.example.com/
```

`--mirror` takes a mirror of Docker Hub. The container registry of your cloud provider usually offers an address for you, and often an npm mirror as well. The programs come from there, so use only addresses you trust; this project does not preset any. They are kept in `.env` as `POPBELL_IMAGE_PREFIX` and `POPBELL_NPM_REGISTRY`.

The archive of a release is already built and needs no npm packages.

## Without Docker

You need Node 22 (22.20 or later), 24 (24.7 or later) or 26. The SQLite interface of earlier versions is not sufficient, so installing and starting are refused there.

```sh
./start.sh --no-docker --behind-proxy https://popbell.example.com
```

The service runs in the background, keeps its data and log in `data/` and listens on this machine only, while your own proxy does HTTPS. It does not start again after a reboot, so for real use let systemd run it: `./start.sh unit` prints a service file for the current directory, and its first lines say how to enable it.

Without a domain, to try it on this machine only, `./start.sh --no-docker` is enough. The AI model can be entered in the console later. If a script or an AI agent installs Popbell and the model should be there from the start, copy `.env.example` to `.env`, fill in `POPBELL_LLM_BASE_URL`, `POPBELL_LLM_MODEL` and `POPBELL_LLM_API_KEY`, and then run `start.sh`. This works with Docker as well.

`dist/` contains everything and needs no `node_modules` at runtime, so you can also do it all by hand:

```sh
npm ci && npm run build   # not needed with a release
cp .env.example .env      # then set at least POPBELL_PUBLIC_URL and POPBELL_TRUST_PROXY in it
node --env-file=.env --disable-warning=ExperimentalWarning dist/server.js
```

To run the service under a user of its own, with the data apart from the program, put the program into `/opt/popbell`, then run as root:

```sh
useradd --system popbell
cp /opt/popbell/.env.example /etc/popbell.env   # set your address in it, as above
chmod 600 /etc/popbell.env                      # systemd reads it, the service need not
```

`/etc/systemd/system/popbell.service` can then look like this. `systemctl enable --now popbell` starts it, and `journalctl -u popbell` shows the link for the password:

```ini
[Unit]
Description=Popbell
After=network.target

[Service]
User=popbell
WorkingDirectory=/opt/popbell
EnvironmentFile=/etc/popbell.env
Environment=POPBELL_DATA_DIR=/var/lib/popbell
StateDirectory=popbell
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning dist/server.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

If `POPBELL_HOST` is not set, the service listens on `127.0.0.1` only. That way nobody can go around the proxy to the port itself and forge an IP address.

## Docker Compose by itself

`start.sh` only writes `.env` and runs `docker compose` for you. You can do without it:

```sh
cp .env.example .env    # set POPBELL_PUBLIC_URL and POPBELL_TRUST_PROXY=1
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
docker compose logs     # after the first start, it contains the link to set the password
```

- `docker-compose.yml` is the service itself. Its port is bound to `127.0.0.1` only.
- `docker-compose.https.yml` adds Caddy with an automatic certificate, and the port of the service is no longer open. The certificate is in the volume `popbell_caddy-data`. Do not delete it lightly, because the certificate authority limits how often you can request a new one.
- `docker-compose.browser.yml` switches to the image with Chromium.

With `COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml` in `.env` you no longer have to write `-f`; `start.sh` remembers the files in the same way. Files of your own can follow after these. The data is in the volume `popbell_popbell-data`. `GET /healthz` is there for health checks.

### Without the files, only with the image

Every release is also published as an image for amd64 and arm64. It does not include Chromium, and HTTPS is up to your own proxy:

```sh
docker run -d --name popbell --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v popbell-data:/data \
  -e POPBELL_PUBLIC_URL=https://popbell.example.com -e POPBELL_TRUST_PROXY=1 \
  ghcr.io/nersscom/popbell:0.8.0
docker logs popbell     # contains the link to set the password
```

`start.sh` knows nothing about this container. To make a backup, download the database in the console and copy the secret with `docker cp popbell:/data/secret .`. To upgrade, remove the container with `docker rm -f popbell` and run the first command again with the new version; the data stays in the volume `popbell-data`.

It is one process with one data directory. Several instances cannot share a database.
