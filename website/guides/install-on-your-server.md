---
title: Install a self-hosted AI chatbot on your own server
description: What your server needs, the command that installs Popbell with an HTTPS certificate, what it prints as it runs, and what to do if it stops.
group: start
order: 1
updated: 2026-12-23
---
You need a Linux server with Docker, a domain pointed at it, and three commands in its terminal. The script builds and starts Popbell, gets an HTTPS certificate, and prints a link where you choose your password. You don't need an AI model key to get started. Without one, Popbell answers from your FAQ and by quoting your pages.

## What to prepare

- A Linux server where you can run your own programs, with at least 1 GB of memory and 2 GB of free disk space. Web hosting without a terminal isn't enough.
- [Docker](https://docs.docker.com/engine/install/) with Compose 2.24.4 or newer.
- A separate domain name for the chat, such as `popbell.example.com`. Create an A record for it at your domain provider pointing to the server's public IP address. Your website keeps its address and can stay where it is.
- Ports 80 and 443 open in both the server's firewall and your cloud provider's firewall. In mainland China, the domain also needs an ICP filing, or the provider will block both ports.

If nginx, another web server, or a hosting panel already uses those ports, you'll need [a slightly different command](behind-nginx-or-a-panel.html).

## Run the script

```sh
git clone https://github.com/nersscom/popbell.git
cd popbell
./start.sh popbell.example.com
```

First, the script checks Docker, the ports, disk space, memory, and the domain. Next, you'll see “Building. The first time takes a few minutes...”, followed by Docker's output, and then “Getting the certificate, usually within a minute...”. When everything is ready, it ends like this:

```text
Popbell is running. Open this link and choose the password:

  https://popbell.example.com/admin/#/setup/setup_...
```

The link only works once. If you lose it before using it, run `./start.sh status` to print it again.

## Set the password and read your website

That link opens a three-step setup page. Choose a password of at least 10 characters, enter your website address, and press “Start reading”. While Popbell is still reading your pages, you can already ask a question there. The third step shows the line of code for your website, and [this guide](add-ai-chat-to-your-website.html) explains where to put it.

Afterwards, open “Channels › Server” in the console. The “Deployment check” tests the connection from your browser to the server and says “Nothing to fix.” when everything is working.

## When the script stops

Each message tells you what to do. While the script is still running its checks, it hasn't changed anything on your server yet, so you can fix the cause and run the same command again.

| It says | What to do |
|---|---|
| There is no Docker on this machine | On Ubuntu it prints the line that installs Docker. Elsewhere follow the link it shows |
| The user … may not use Docker | Run `sudo ./start.sh popbell.example.com`, and use `sudo` from then on |
| Port 80 is in use by … | Another web server is running. Let it do HTTPS, with the command that the message shows |
| Only … MB are left on the disk | Free some space. The installation takes about 2 GB |
| The build failed | Read the last lines above the message. If a download timed out, try again or name a mirror with `--mirror` and `--npm-registry` |
| The server runs, but there is no certificate … yet | Check the A record and both ports. Popbell keeps trying by itself, so there is nothing to install again |

Two issues only print a note and won't stop the script: a domain that doesn't point to this server yet, and less than about 1 GB of memory.

## Back it up and upgrade it

```sh
./start.sh backup
git pull
./start.sh
```

The first line writes a backup to `backups/` while Popbell keeps running. The backup holds your conversations and keys, so copy it to another machine. The next two lines pull the new version and start Popbell with the same options you used the first time. Popbell will be offline for a few seconds. You can't go back to an older version with the new database; to roll back, restore the backup as described in the [deployment guide](https://github.com/nersscom/popbell/blob/main/docs/DEPLOY.md#restore).

## Without a domain or without Docker

Running `./start.sh --demo` without a domain starts a trial with a demo website that's only accessible from that machine. If you're connected over SSH, the script prints the command to open it on your own computer.

`./start.sh --no-docker` runs on Node 22 (22.20 or later), 24 (24.7 or later), or 26 instead of Docker. Because automatic certificates need Docker, your own web server has to handle HTTPS. Popbell also won't start automatically after a reboot until you set it up with systemd; run `./start.sh unit` to print the unit file.

## What this installation can't do

Popbell runs on a single server. Multiple servers can't share the load or take over from each other, so the chat is offline while that server is. Updates and backups don't run automatically: you run the commands above. The certificate is only issued for a domain, not for a bare IP address.

Full-sentence answers, follow-up questions, and Prep (which writes the FAQ from your pages) need an AI model. You can [connect one](connect-an-ai-model.html) later at any time.
