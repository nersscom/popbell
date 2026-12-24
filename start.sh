#!/bin/sh
# Starts Popbell on this machine, and upgrades it: ./start.sh help

set -u
CDPATH='' cd -- "$(dirname -- "$0")" || exit 1

# ---- words -------------------------------------------------------------------

# A terminal that does not use UTF-8 cannot show Chinese.
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
  zh*[Uu][Tt][Ff]*8) zh=1 ;;
  *) zh= ;;
esac

# say <Chinese> <English>
say() {
  if [ -n "$zh" ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi
}
note() {
  { echo; say "注意：$1" "Note: $2"; } >&2
}
die() {
  { echo; say "$1" "$2"; } >&2
  exit 1
}

usage() {
  say '用法：
  ./start.sh popbell.example.com                        正式使用：HTTPS，自动申请和续期证书
  ./start.sh --behind-proxy https://popbell.example.com 正式使用：HTTPS 由你自己的 nginx 等反向代理提供
  ./start.sh                                       在本机试用；已经装过时，按原来的方式升级或重启

选项：
  --demo               加一个演示网站
  --website            Popbell 项目自己的官网，带演示网站和试用后台，只有 popbell.dev 需要
  --browser            带上 Chromium，读取需要 JavaScript 的网页，镜像多几百 MB
  --port 9000          换一个本机端口，默认 8787
  --no-docker          不用 Docker，直接用这台机器上的 Node 运行
  --local              从正式使用改回本机试用
  --mirror 地址        从这个镜像站下载 Docker 官方镜像，例如云服务商给你的加速地址
  --npm-registry 地址  从这个地址下载 npm 包

其他命令：
  ./start.sh status    是否在运行，后台地址是什么
  ./start.sh logs      最近的日志；加 -f 持续显示
  ./start.sh stop      停止，数据保留
  ./start.sh backup    备份到 backups/，不用停机
  ./start.sh unit      不用 Docker 时：打印 systemd 服务文件

选项记在 .env 里，下次不用再写。详细说明见 docs/DEPLOY.zh.md。' \
    'Usage:
  ./start.sh popbell.example.com                        For real use: HTTPS with an automatic certificate
  ./start.sh --behind-proxy https://popbell.example.com For real use: your own nginx or other proxy does HTTPS
  ./start.sh                                       Try it on this machine. If it is installed already:
                                                   upgrade or restart it the way it was

Options:
  --demo               Add a demo website
  --website            The website of the Popbell project itself, with the demo website and a trial console:
                       only popbell.dev needs it
  --browser            Include Chromium, to read pages that need JavaScript: several hundred MB more
  --port 9000          Use another local port than 8787
  --no-docker          Run with the Node of this machine instead of Docker
  --local              Go back from real use to a trial on this machine
  --mirror ADDRESS     Download the official Docker images from this mirror of Docker Hub
  --npm-registry URL   Download npm packages from there

Other commands:
  ./start.sh status    Whether it runs, and the address of the console
  ./start.sh logs      The latest log lines; add -f to follow
  ./start.sh stop      Stop it and keep the data
  ./start.sh backup    Write a backup to backups/ while it runs
  ./start.sh unit      Without Docker: print a systemd unit

Options are kept in .env, so they need not be repeated. More in docs/DEPLOY.md.
中文说明：LANG=zh_CN.UTF-8 ./start.sh help'
}

# ---- .env --------------------------------------------------------------------

# The value that Compose and Node see: the last line counts, without quotes.
read_env() {
  [ -f .env ] || return 0
  KEY=$1 awk '
    { sub(/\r$/, ""); sub(/^[ \t]*(export[ \t]+)?/, "") }
    $0 ~ "^" ENVIRON["KEY"] "[ \t]*=" {
      sub(/^[^=]*=[ \t]*/, "")
      quote = substr($0, 1, 1)
      if (quote == "\"" || quote == "\047") { $0 = substr($0, 2); sub(quote ".*", "") }
      else { sub(/[ \t]+#.*/, ""); sub(/[ \t]+$/, "") }
      value = $0
    }
    END { print value }' .env
}

# Changes the line that counts, or adds one at the end. Every other line stays as it is.
write_env() {
  [ "$(read_env "$1")" = "$2" ] && return
  (
    umask 077
    KEY=$1 VALUE=$2 awk '
      BEGIN { setting = "^[ \t]*(export[ \t]+)?" ENVIRON["KEY"] "[ \t]*=" }
      NR == FNR { if ($0 ~ setting) last = FNR; if (/^# ---- Set by start\.sh/) titled = 1; next }
      FNR == last { print ENVIRON["KEY"] "=" ENVIRON["VALUE"]; next }
      { print }
      END {
        if (last) exit
        if (!titled) print "\n# ---- Set by start.sh, which changes these lines when it is given other options ----\n"
        print ENVIRON["KEY"] "=" ENVIRON["VALUE"]
      }' .env .env >.env.new && cat .env.new >.env
  ) || die '没能写入 .env。请检查磁盘空间和文件权限。' 'Could not write .env. Check the disk space and the permissions.'
  rm -f .env.new
}

create_env() {
  if [ ! -f .env ]; then (umask 077 && cp .env.example .env) || exit 1; fi
  # It holds keys.
  chmod 600 .env 2>/dev/null
}

# ---- what is installed ---------------------------------------------------------

dc() { docker compose "$@"; }

has_file() {
  case ":$(read_env COMPOSE_FILE):" in *":$1:"*) return 0 ;; *) return 1 ;; esac
}

# The Compose files in use. Files that the owner has added stay, and come last, so that they win.
compose_files() {
  files=docker-compose.yml
  [ -n "$https" ] && files=$files:docker-compose.https.yml
  [ -n "$browser" ] && files=$files:docker-compose.browser.yml
  # An add-on brings a file that puts it into the container.
  [ -f docker-compose.addon.yml ] && files=$files:docker-compose.addon.yml
  others=$(read_env COMPOSE_FILE)
  # Compose reads this one by itself, but only as long as nobody names the files.
  [ -z "$others" ] && [ -f docker-compose.override.yml ] && others=docker-compose.override.yml
  for file in $(echo "$others" | tr ':' ' '); do
    case $file in
      docker-compose.yml | docker-compose.https.yml | docker-compose.browser.yml | docker-compose.addon.yml) ;;
      *) files=$files:$file ;;
    esac
  done
  echo "$files"
}

is_up() { dc ps --status running --services 2>/dev/null | grep -qx "$1"; }

data_dir() {
  dir=$(read_env POPBELL_DATA_DIR)
  echo "${dir:-./data}"
}

# The process that an earlier --no-docker started. The number alone may belong to another program by now.
node_pid() {
  pid=$(cat "$(data_dir)/server.pid" 2>/dev/null) && [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || return 1
  { tr '\0' ' ' <"/proc/$pid/cmdline" || ps -o command= -p "$pid"; } 2>/dev/null |
    grep -q 'dist/server\.js' || return 1
  echo "$pid"
}

by_systemd() {
  command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet popbell 2>/dev/null
}

# Runs JavaScript where the server runs: the image has no curl.
in_server() {
  if [ -n "$node" ]; then
    POPBELL_HOST=$(read_env POPBELL_HOST) POPBELL_PORT=$port node -e "$1"
  else
    dc exec -T popbell node -e "$1" </dev/null
  fi
}

LOCAL='const { POPBELL_HOST: h, POPBELL_PORT: p } = process.env;
const local = `http://${!h || h === "0.0.0.0" || h === "::" ? "127.0.0.1" : h}:${p || 8787}`;
const read = (url) => fetch(url, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
const answers = (origin) =>
  read(`${origin}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1));'
is_healthy() { in_server "$LOCAL answers(local)" >/dev/null 2>&1; }

server_log() {
  if [ -n "$node" ]; then
    cat "$(data_dir)/server.log"
  else
    dc logs --no-color --no-log-prefix popbell
  fi 2>/dev/null
}

# The console, or while nobody has set a password the link that lets the owner do it.
console_link() {
  state=$(in_server "$LOCAL read(local + '/admin/api/me').then((me) => console.log(me.state))" 2>/dev/null)
  path=
  if [ "$state" = setup ]; then
    path=$(server_log | sed -n 's|.*/admin/\(#/setup/[A-Za-z0-9_-]*\).*|\1|p' | tail -n 1)
  fi
  echo "${url:-http://localhost:$port}/admin/$path"
}

# ---- checks, before anything is changed ----------------------------------------

# Docker's own packages and those of Ubuntu have different names, and "apt install docker.io" alone brings no plugins.
how_to_install() {
  packages=
  if dpkg-query -W -f '${Status}' docker-ce 2>/dev/null | grep -q ' installed'; then
    packages='docker-compose-plugin docker-buildx-plugin'
  elif command -v apt >/dev/null 2>&1 && grep -q '^ID=ubuntu' /etc/os-release 2>/dev/null; then
    packages='docker.io docker-compose-v2 docker-buildx'
  fi
  how_zh="安装办法：$1"
  how_en="How to install it: $1"
  [ -z "$packages" ] || {
    how_zh="运行下面这行就能装好，然后再运行一次：
sudo apt update && sudo apt install -y $packages"
    how_en="This installs it. Then run this again:
sudo apt update && sudo apt install -y $packages"
  }
}

check_docker() {
  command -v docker >/dev/null 2>&1 || {
    how_to_install https://docs.docker.com/engine/install/
    die "这台机器上没有 Docker。$how_zh

不想装 Docker 的话，装好 Node 22（22.20 以上）、24（24.7 以上）或 26，然后运行：./start.sh --no-docker" \
      "There is no Docker on this machine. $how_en

Or without Docker: install Node 22 (22.20 or newer), 24 (24.7 or newer) or 26, and run ./start.sh --no-docker"
  }
  compose=$(docker compose version --short 2>/dev/null | sed 's/^v//')
  if ! echo "${compose:-0}" | awk -F '[.+-]' '{ exit !($1 > 2 || $1 == 2 && ($2 > 24 || $2 == 24 && $3 >= 4)) }'; then
    how_to_install https://docs.docker.com/compose/install/linux/
    die "需要 Docker Compose 2.24.4 以上，这台机器上的版本：${compose:-没有安装}。它是 Docker 的一个插件。$how_zh" \
      "Docker Compose 2.24.4 or newer is needed. This machine has ${compose:-none}. It is a plugin of Docker. $how_en"
  fi
  if ! docker buildx version >/dev/null 2>&1; then
    how_to_install https://docs.docker.com/build/install-buildx/
    die "还缺 Docker 的插件 buildx，构建时要用。$how_zh" "Docker's plugin buildx is missing. It is needed to build. $how_en"
  fi
  if ! problem=$(docker ps -q 2>&1 >/dev/null); then
    case $problem in
      *'permission denied'*) die \
        "用户 $(id -un) 没有使用 Docker 的权限。
最简单的办法是用管理员身份运行：sudo ./start.sh，后面照常加选项。
也可以把这个用户加进 docker 组，然后重新登录：sudo usermod -aG docker $(id -un)
这个组的成员等于拥有管理员权限。" \
        "The user $(id -un) may not use Docker.
The simplest way is to run this as administrator: sudo ./start.sh, with the same options.
Or add the user to the docker group and sign in again: sudo usermod -aG docker $(id -un)
Members of that group have the power of an administrator." ;;
      *) die \
        "Docker 装好了，但没有在运行。
Linux 上启动它：sudo systemctl enable --now docker
macOS 上打开 Docker Desktop，等它显示已启动。
Docker 的原话：$problem" \
        "Docker is installed, but it is not running.
On Linux, start it: sudo systemctl enable --now docker
On macOS, open Docker Desktop and wait until it has started.
Docker says: $problem" ;;
    esac
  fi
}

check_node() {
  version=$(node -p 'process.versions.node' 2>/dev/null)
  echo "${version:-0}" | awk -F . '{ exit !($1 == 22 && $2 >= 20 || $1 == 24 && $2 >= 7 || $1 > 25) }' || die \
    "需要 Node 22（22.20 以上）、24（24.7 以上）或 26，这台机器上的版本：${version:-没有安装}。
安装办法：https://nodejs.org/zh-cn/download" \
    "Node 22 (22.20 or newer), 24 (24.7 or newer) or 26 is needed. This machine has ${version:-none}.
How to install it: https://nodejs.org/en/download"
  [ -f dist/server.js ] || command -v npm >/dev/null 2>&1 || die \
    '从源代码运行需要 npm。装上它，或者改用发布版的压缩包，那里面是编译好的。' \
    'Running from the source code takes npm. Install it, or use the release bundle, which is already built.'
}

# The program that listens on this port, "?" when the system does not tell, nothing when the port is free.
port_user() {
  { ss -ltnp || netstat -ltnp || netstat -an; } 2>/dev/null | awk -v port="$1" '
    /LISTEN/ && $4 ~ "[.:]" port "$" {
      name = "?"
      if (match($0, /\(\("[^"]+/)) name = substr($0, RSTART + 3, RLENGTH - 3)
      else if ($7 ~ /^[0-9]+\//) { name = $7; sub(/^[0-9]+\//, "", name); sub(/:$/, "", name) }
      # The name that Node 24 gives itself.
      if (name == "MainThread") name = "node"
      print name
      exit
    }'
}

check_ports() {
  if [ -n "$https" ]; then
    [ -n "$had_https" ] && is_up caddy && return
    for number in 80 443; do
      user=$(port_user $number)
      [ -z "$user" ] && continue
      [ "$user" = '?' ] && user_zh=另一个程序 user='another program' || user_zh=" $user "
      die "端口 $number 已经被${user_zh}占用，而自动申请证书需要 80 和 443。
如果那是你的 nginx、宝塔或其他网站服务，让它继续管 HTTPS，改用：
  ./start.sh --behind-proxy $url
如果那个程序没有用了，停掉它再运行一次。" \
        "Port $number is in use by $user, but the automatic certificate needs 80 and 443.
If that is your nginx or another web server, let it do HTTPS and run this instead:
  ./start.sh --behind-proxy $url
If you no longer need that program, stop it and run this again."
    done
    return
  fi
  if [ "$port" = "$old_port" ] && [ -z "$had_https" ]; then
    if [ -n "$node" ]; then node_pid >/dev/null && return; else is_up popbell && return; fi
  fi
  user=$(port_user "$port")
  [ -z "$user" ] && return
  [ "$user" = '?' ] && user_zh=另一个程序 user='another program' || user_zh=" $user "
  die "端口 $port 已经被${user_zh}占用。
换一个端口：在刚才的命令后面加上 --port $((port + 1))
如果占用它的是以前启动的 Popbell，先停掉那一个。" \
    "Port $port is in use by $user.
Choose another one: add --port $((port + 1)) to the command.
If it is an earlier copy of Popbell, stop that one first."
}

check_domain() {
  found=$({ getent ahosts "$1" || getent hosts "$1" || dscacheutil -q host -a name "$1" ||
    nslookup "$1" | sed '1,/^$/d'; } 2>/dev/null |
    awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^[0-9]+\.[0-9.]+$/ || $i ~ /^[0-9a-f]*:[0-9a-f:]+$/) print $i }' | sort -u)
  if [ -z "$found" ]; then
    note "$1 还没有解析到任何地址。请在域名服务商那里加一条 A 记录，指向这台服务器的公网地址。解析生效之前申请不到证书，生效后会自动再试。" \
      "$1 does not lead to any address yet. Add an A record at your domain provider that points to the public address of this server. The certificate has to wait until then, and is tried again by itself."
    return
  fi
  own=$({ ip -o addr || ifconfig -a; } 2>/dev/null | tr -s ' \t/' '\n\n\n' | sed 's/^addr://')
  for address in $found; do
    echo "$own" | grep -qxF "$address" && return
  done
  note "$1 指向 $(echo $found)。请确认这是这台服务器的公网地址，否则申请不到证书。" \
    "$1 leads to $(echo $found). Make sure that this is the public address of this server, otherwise there will be no certificate."
}

check_space() {
  where=.
  if [ -z "$node" ]; then
    where=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)
    # On macOS that directory is inside Docker's virtual machine.
    [ -d "$where" ] || where=.
  fi
  disk=$(df -Pk "$where" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024), $6 }')
  if [ -n "$disk" ] && [ "${disk%% *}" -lt 2048 ]; then
    problem_zh="磁盘 ${disk#* } 只剩 ${disk%% *} MB，安装大约需要 2 GB。"
    problem_en="Only ${disk%% *} MB are left on the disk ${disk#* }, and the installation takes about 2 GB."
    # What runs already must still be able to start again.
    [ -n "$installed" ] || die "$problem_zh
先清理出一些空间，再运行一次。" "$problem_en
Free some space, then run this again."
    note "$problem_zh" "$problem_en"
  fi
  memory=$(awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null ||
    sysctl -n hw.memsize 2>/dev/null | awk '{ print int($1 / 1048576) }')
  need=900
  [ -n "$browser" ] && need=1800
  if [ -n "$memory" ] && [ "$memory" -lt "$need" ]; then
    note "这台机器有 $memory MB 内存，偏少。读取较大的 Office、PDF 文件或启用浏览器时可能不够，建议 $((need / 900)) GB 以上。" \
      "This machine has $memory MB of memory, which is little. Large Office or PDF files and the browser may need more: $((need / 900)) GB or above is better."
  fi
}

# ---- start ---------------------------------------------------------------------

bad_option() {
  die "$1
全部用法：./start.sh help" "$2
All options: ./start.sh help"
}

# A domain as people paste it: with https://, a path, capital letters.
read_domain() {
  domain=$(printf '%s' "$1" | tr '[:upper:]\n' '[:lower:] ' | sed 's|^https\{0,1\}://||; s|[/?#].*$||; s|\.$||')
  case $domain in
    *:*) bad_option "自动申请证书时不能指定端口：${domain}。HTTPS 固定用 443。" \
      "Leave out the port in $domain: with the automatic certificate, HTTPS always uses 443." ;;
    *[!0-9.]*) ;;
    *) bad_option "$domain 是 IP 地址，自动申请证书需要域名。只想先试用的话，直接运行 ./start.sh" \
      "$domain is an IP address, but the automatic certificate needs a domain. Just to try it, run ./start.sh" ;;
  esac
  printf '%s' "$domain" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$' ||
    bad_option "“$1”不像一个域名，应当像 popbell.example.com。中文域名请写成 xn-- 开头的形式。" \
      "\"$1\" does not look like a domain such as popbell.example.com. Write names with other letters in their xn-- form."
}

# The address at the owner's own proxy: a port is fine, a path is not.
read_proxy_url() {
  url=$(printf '%s' "${1%/}" | tr '[:upper:]\n' '[:lower:] ')
  case $url in http://* | https://*) ;; *) url=https://$url ;; esac
  printf '%s' "$url" | grep -Eq '^https?://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]+)?$' ||
    bad_option "--behind-proxy 后面要写访客用的完整地址，不带路径，例如 https://popbell.example.com，而不是“$1”。" \
      "--behind-proxy takes the address that visitors use, without a path, such as https://popbell.example.com, not \"$1\"."
}

read_options() {
  while [ $# -gt 0 ]; do
    case $1 in
      --*=*)
        option=$1
        shift
        set -- "${option%%=*}" "${option#*=}" "$@"
        ;;
    esac
    case $1 in
      --port | --behind-proxy | --mirror | --npm-registry)
        [ -n "${2:-}" ] || bad_option "$1 后面要写一个值。" "$1 needs a value."
        ;;
    esac
    case $1 in
      --demo) demo=1 ;;
      --website) website=1 ;;
      --browser) browser=1 ;;
      --no-docker) node=1 ;;
      --local) mode=local ;;
      --behind-proxy) mode=proxy; read_proxy_url "$2"; shift ;;
      --port) port=$2; shift ;;
      --mirror) prefix=$(printf '%s' "$2" | sed 's|^https\{0,1\}://||; s|/*$||')/library/; shift ;;
      --npm-registry)
        case $2 in https://* | http://*) registry=$2 ;; *) bad_option \
          "--npm-registry 后面要写完整的地址，以 https:// 开头，而不是“$2”。" \
          "--npm-registry takes a whole address that starts with https://, not \"$2\"." ;; esac
        shift
        ;;
      -*) bad_option "没有 $1 这个选项。" "There is no option $1." ;;
      *)
        [ "$mode" = https ] && bad_option "只能写一个域名，多出来的是“$1”。" "One domain is enough: \"$1\" is one too many."
        mode=https
        read_domain "$1"
        url=https://$domain
        ;;
    esac
    shift
  done
  echo "$port" | awk '{ exit !(/^[0-9]+$/ && $0 >= 1 && $0 <= 65535) }' ||
    bad_option "端口应当是 1 到 65535 之间的数字，而不是“${port}”。" "A port is a number from 1 to 65535, not \"$port\"."
}

save_options() {
  create_env
  case $mode in
    https | proxy)
      write_env POPBELL_PUBLIC_URL "$url"
      # A higher number is the owner's: there is a CDN in front.
      case $(read_env POPBELL_TRUST_PROXY) in '' | 0) write_env POPBELL_TRUST_PROXY 1 ;; esac
      ;;
    local)
      write_env POPBELL_PUBLIC_URL ''
      case $(read_env POPBELL_TRUST_PROXY) in '' | 0) ;; *) write_env POPBELL_TRUST_PROXY 0 ;; esac
      ;;
  esac
  [ "$port" = "$old_port" ] || write_env POPBELL_PORT "$port"
  [ -n "$demo" ] && write_env POPBELL_DEMO 1
  [ -n "$website" ] && write_env POPBELL_WEBSITE 1
  old_prefix=$(read_env POPBELL_IMAGE_PREFIX) old_registry=$(read_env POPBELL_NPM_REGISTRY)
  [ -n "$prefix" ] && write_env POPBELL_IMAGE_PREFIX "$prefix"
  [ -n "$registry" ] && write_env POPBELL_NPM_REGISTRY "$registry"
  if [ -n "$node" ]; then
    write_env POPBELL_RUNTIME node
    # Docker publishes the port on this machine only. Without it the server has to be told.
    [ -n "$(read_env POPBELL_HOST)" ] || write_env POPBELL_HOST 127.0.0.1
    [ -n "$browser" ] && [ -z "$(read_env POPBELL_CHROME)" ] && write_env POPBELL_CHROME auto
  else
    files=$(compose_files)
    [ "$files" = docker-compose.yml ] && [ -z "$(read_env COMPOSE_FILE)" ] || write_env COMPOSE_FILE "$files"
  fi
  registry=$(read_env POPBELL_NPM_REGISTRY)
}

# Otherwise a mistyped mirror would make every later start fail, with an address that nobody remembers.
forget_addresses() {
  write_env POPBELL_IMAGE_PREFIX "$old_prefix"
  write_env POPBELL_NPM_REGISTRY "$old_registry"
}

start_docker() {
  say '正在构建，第一次要几分钟……' 'Building. The first time takes a few minutes...'
  # Before the running service is touched.
  if ! dc build || { [ -n "$https" ] && ! dc pull caddy; }; then
    forget_addresses
    die '没有构建成功，原因在上面的最后几行。已经在运行的服务不受影响。
如果是下载超时或连不上，换一个下载地址再试：
  ./start.sh --mirror 你的镜像加速地址 --npm-registry 你的 npm 镜像地址
镜像加速地址通常可以在云服务商的容器镜像服务里找到。只用你信任的地址：程序是从那里下载的。
要改回官方地址，就用 docker.io 和 https://registry.npmjs.org/。' \
      'The build failed. The last lines above say why. A service that is already running is not affected.
If a download timed out, try again with other addresses:
  ./start.sh --mirror YOUR_DOCKER_MIRROR --npm-registry YOUR_NPM_MIRROR
Cloud providers usually offer both. Use only addresses you trust: the programs come from there.
The official ones are docker.io and https://registry.npmjs.org/.'
  fi
  dc up -d --remove-orphans || failed
}

start_node() {
  # The release bundle comes without src/ and is already built.
  if [ -d src ]; then
    say '正在编译……' 'Building...'
    NPM_CONFIG_REGISTRY=$registry npm ci && npm run build || {
      forget_addresses
      die '没有编译成功，原因在上面的最后几行。下载超时的话，加上 --npm-registry 换一个下载地址。' \
        'The build failed. The last lines above say why. If a download timed out, choose another address with --npm-registry.'
    }
  fi
  stop_node
  dir=$(data_dir)
  (umask 077 && mkdir -p "$dir") || die "不能创建数据目录 ${dir}。请检查上一级目录的写入权限，再运行一次。" \
    "Cannot create the data directory $dir. Check that you can write to the directory above it, then run this again."
  umask 077
  nohup node --env-file=.env --disable-warning=ExperimentalWarning dist/server.js </dev/null >"$dir/server.log" 2>&1 &
  echo $! >"$dir/server.pid"
}

stop_node() {
  pid=$(node_pid) || return 0
  kill "$pid"
  # It ends the running answers first, within 15 seconds.
  tries=0
  while node_pid >/dev/null; do
    tries=$((tries + 1))
    [ $tries -gt 20 ] && die "进程 $pid 没有停下来。用 kill -9 $pid 强制结束它，再运行一次。" "Process $pid did not stop. End it with kill -9 $pid, then run this again."
    sleep 1
  done
}

failed() {
  { echo; server_log | tail -n 20; } >&2
  die '服务没有启动成功，上面是它最后的日志。改好之后再运行一次 ./start.sh' \
    'The server did not start. Above are its last log lines. Fix the cause and run ./start.sh again.'
}

wait_until_healthy() {
  tries=0
  until is_healthy; do
    tries=$((tries + 1))
    # A mistake in .env ends the server at once: no use in waiting then.
    if [ $tries -gt 3 ]; then
      if [ -n "$node" ]; then node_pid >/dev/null || failed; else is_up popbell || failed; fi
    fi
    [ $tries -gt 60 ] && failed
    sleep 1
  done
}

# Whether Caddy already answers with a valid certificate. Asked from inside, because not every network lets a machine
# reach its own public address.
has_certificate() {
  in_server "const name = '${url#https://}';
    require('node:https').get({ host: 'caddy', servername: name, headers: { host: name }, path: '/healthz', timeout: 5000 },
      (r) => process.exit(r.statusCode === 200 ? 0 : 1))
      .on('error', () => process.exit(1)).on('timeout', () => process.exit(1))" >/dev/null 2>&1
}

wait_for_certificate() {
  has_certificate && return
  say '正在申请证书，通常不到一分钟……' 'Getting the certificate, usually within a minute...'
  tries=0
  while [ $tries -lt 30 ]; do
    sleep 3
    has_certificate && return
    tries=$((tries + 1))
  done
  {
    echo
    # The reasons quote names, which JSON writes as \".
    dc logs --no-color --no-log-prefix caddy 2>/dev/null | sed "s/\\\\\"/'/g" |
      sed -n 's/.*"level":"error".*"error":"\([^"]*\)".*/\1/p' | tail -n 3
  } >&2
  die "服务已经启动，但还没有拿到 ${url#https://} 的证书。上面如果有原因，是证书机构说的。请检查：
1. 域名的 A 记录指向这台服务器的公网地址。
2. 云服务商的安全组和这台机器的防火墙都放行了 80 和 443 端口。
3. 服务器在中国大陆的话，域名要先备案，否则服务商会拦截这两个端口。
改好后不用重装，它会自己再试。证书到了就能打开：
  $link" \
    "The server runs, but there is no certificate for ${url#https://} yet. Lines above, if any, are what the certificate authority says. Check:
1. The A record of the domain points to the public address of this server.
2. The firewall of this machine and of your cloud provider let ports 80 and 443 through.
There is nothing to install again: it keeps trying by itself. Once the certificate is there, open:
  $link"
}

show_link() {
  echo
  if [ -n "$url" ] && [ -z "$https" ] && ! in_server "$LOCAL answers('$url')" >/dev/null 2>&1; then
    say "服务已经启动，但 $url 还没有转到这里。在你的反向代理里，把它转发到 http://127.0.0.1:${port}，写法见 docs/DEPLOY.zh.md 的“反向代理”。" \
      "The server runs, but $url does not lead here yet. Let your reverse proxy pass it on to http://127.0.0.1:$port: see \"Reverse proxy\" in docs/DEPLOY.md."
    say '然后打开：' 'Then open:'
  else
    case $link in
      */setup/*) say 'Popbell 已经启动。打开这个链接，设置管理员密码：' 'Popbell is running. Open this link and choose the password:' ;;
      *) say 'Popbell 已经启动。打开管理后台：' 'Popbell is running. Open the console:' ;;
    esac
  fi
  printf '\n  %s\n\n' "$link"
  if [ -z "$url" ] && [ -n "${SSH_CONNECTION:-}" ]; then
    say "这个地址只在这台机器上能打开。你是用 SSH 连过来的，所以先在自己的电脑上运行下面这行，并保持它开着：
  ssh -L $port:localhost:$port $(id -un)@你连接这台机器用的地址
" "The address works on this machine only. You are connected through SSH, so first run this on your own computer and leave it open:
  ssh -L $port:localhost:$port $(id -un)@THE_ADDRESS_OF_THIS_MACHINE
"
  fi
  if [ "$(read_env POPBELL_WEBSITE)" = 1 ]; then
    say "官网：${url:-http://localhost:$port}/    演示网站：/demo/    试用后台：/try/" \
      "Website: ${url:-http://localhost:$port}/    Demo website: /demo/    Trial console: /try/"
  elif [ "$(read_env POPBELL_DEMO)" = 1 ]; then
    say "演示网站：${url:-http://localhost:$port}/demo/" "Demo website: ${url:-http://localhost:$port}/demo/"
  fi
  if [ -n "$node" ] && [ "$(id -u)" = 0 ] && command -v systemctl >/dev/null 2>&1; then
    say '机器重启后不会自动启动。交给 systemd 管理的办法：./start.sh unit' \
      'It does not start again by itself after a reboot. To let systemd take care of it: ./start.sh unit'
  fi
}

start() {
  mode= domain= demo= website= prefix= registry=
  read_options "$@"
  installed=
  [ -f .env ] && installed=1
  if [ -f .env ] && [ ! -r .env ]; then
    die '.env 属于另一个用户，读不了。上次是用 sudo 运行的话，这次也用 sudo。' \
      '.env belongs to another user. If you used sudo the last time, use it again.'
  fi
  had_https=$https
  case $mode in
    https) https=1 ;;
    local) https='' url='' ;;
    proxy) https='' ;;
  esac
  was_node=$(read_env POPBELL_RUNTIME)
  if [ -n "$https" ] && [ -n "$was_node" ]; then
    die "现在的安装没有用 Docker，而自动申请证书需要 Docker。让你自己的反向代理（nginx、宝塔等）提供 HTTPS：
  ./start.sh --behind-proxy $url
要改成用 Docker 运行，先从 .env 里删掉 POPBELL_RUNTIME 那一行。数据要另外搬过去，见 docs/DEPLOY.zh.md 的“恢复”。" \
      "This installation runs without Docker, but the automatic certificate needs it. Let your own reverse proxy such as nginx do HTTPS:
  ./start.sh --behind-proxy $url
To change to Docker, first remove the line POPBELL_RUNTIME from .env. The data has to be moved: see \"Restore\" in docs/DEPLOY.md."
  elif [ -n "$https" ] && [ -n "$node" ]; then
    die "自动申请证书需要 Docker。不用 Docker 时，HTTPS 由你自己的反向代理（nginx、宝塔等）提供：
  ./start.sh --no-docker --behind-proxy $url" \
      "The automatic certificate needs Docker. Without Docker, your own reverse proxy such as nginx does HTTPS:
  ./start.sh --no-docker --behind-proxy $url"
  fi
  if [ -n "$https" ] && [ "$port" != "$old_port" ]; then
    bad_option '有域名时不用 --port：对外只用 80 和 443。' 'With a domain there is no use for --port: only 80 and 443 are open.'
  fi
  if [ -n "$node" ]; then
    check_node
    by_systemd && die \
      '这个服务由 systemd 管理。重启它：sudo systemctl restart popbell
从源代码升级的话，先运行 npm ci && npm run build' \
      'systemd runs this service. To restart it: sudo systemctl restart popbell
If you upgrade from the source code, run npm ci && npm run build before that.'
    [ -z "$installed" ] || [ -n "$was_node" ] ||
      note '如果以前用 Docker 运行过，那时的数据在 Docker 的卷里，不会自动搬过来。先用 Docker 的方式运行 ./start.sh backup，再按 docs/DEPLOY.zh.md 的“恢复”操作。' \
        'If you have run it with Docker before, that data is in a Docker volume and does not move here by itself. Make a backup of it with ./start.sh backup first, then restore it as described under "Restore" in docs/DEPLOY.md.'
  else
    check_docker
  fi
  check_ports
  check_space
  [ "$mode" = https ] && check_domain "$domain"

  save_options
  if [ -n "$node" ]; then start_node; else start_docker; fi
  wait_until_healthy
  link=$(console_link)
  [ -n "$https" ] && wait_for_certificate
  show_link
}

# ---- other commands ------------------------------------------------------------

stop() {
  if [ -n "$node" ]; then
    by_systemd && die '这个服务由 systemd 管理：sudo systemctl stop popbell' \
      'systemd runs this service: sudo systemctl stop popbell'
    stop_node
  else
    dc stop || exit 1
  fi
  say '已经停止，数据都还在。再次启动：./start.sh' 'Stopped. The data is still there. To start it again: ./start.sh'
}

status() {
  [ -n "$node" ] || dc ps
  if is_healthy; then
    say "正在运行：$(console_link)" "Running: $(console_link)"
    [ -z "$https" ] || has_certificate || say '还没有拿到证书。原因见：./start.sh logs caddy' \
      'There is no certificate yet. The reason is in ./start.sh logs caddy'
  else
    say '没有在运行。启动：./start.sh；看原因：./start.sh logs' 'Not running. To start it: ./start.sh. To see why: ./start.sh logs'
    exit 1
  fi
}

logs() {
  if [ -z "$node" ]; then
    dc logs --tail 200 "$@"
  elif by_systemd; then
    journalctl -u popbell -n 200 "$@"
  else
    tail -n 200 "$@" "$(data_dir)/server.log"
  fi
}

# The database is being written to, so a plain copy of the file could be damaged. SQLite makes a whole one next to it,
# under a name that the server cleans up if this is interrupted.
COPY_DATABASE='
const { DatabaseSync } = require("node:sqlite"), fs = require("node:fs"), dir = process.env.POPBELL_DATA_DIR;
process.umask(0o77);
const source = `${dir}/knowledge.db`, disk = fs.statfsSync(dir);
if (disk.bavail * disk.bsize < fs.statSync(source).size + 1e8) throw new Error("Not enough free disk space");
const copy = `${dir}/.backup-${require("node:crypto").randomBytes(8).toString("hex")}.tmp`;
process.on("exit", () => fs.rmSync(copy, { force: true }));
const db = new DatabaseSync(source, { readOnly: true });
db.exec("PRAGMA busy_timeout = 5000");
db.prepare("VACUUM INTO ?").run(copy);
fs.createReadStream(copy).pipe(process.stdout);'
READ_SECRET='process.stdout.write(require("node:fs").readFileSync(`${process.env.POPBELL_DATA_DIR}/secret`))'

# Also while the server is stopped.
in_data() {
  if [ -n "$node" ]; then
    POPBELL_DATA_DIR=$(data_dir) node --disable-warning=ExperimentalWarning -e "$1"
  elif is_up popbell; then
    dc exec -T popbell node --disable-warning=ExperimentalWarning -e "$1" </dev/null
  else
    dc run --rm -T --no-deps --entrypoint node popbell --disable-warning=ExperimentalWarning -e "$1" </dev/null
  fi
}

backup() {
  target=backups/$(date -u +%Y%m%dT%H%M%SZ)
  umask 077
  mkdir -p "$target" || exit 1
  if ! in_data "$COPY_DATABASE" >"$target/knowledge.db" ||
    { [ -z "$(read_env POPBELL_SECRET)" ] && ! in_data "$READ_SECRET" >"$target/secret"; } ||
    { [ -f .env ] && ! cp .env "$target/env"; }; then
    rm -rf "$target"
    die '没有备份成功，原因在上面。' 'The backup failed. The reason is above.'
  fi
  say "已备份到 $PWD/$target
里面有访客的对话和你的密钥，请放到另一台机器上妥善保管。恢复的办法见 docs/DEPLOY.zh.md 的“恢复”。" \
    "The backup is in $PWD/$target
It holds conversations and your keys: keep it safe, and on another machine. How to restore it: \"Restore\" in docs/DEPLOY.md."
}

unit() {
  dir=$(data_dir)
  case $dir in /*) ;; *) dir=$PWD/${dir#./} ;; esac
  # shellcheck disable=SC2012
  owner=$(ls -ld "$dir" 2>/dev/null | awk '{ print $3 }')
  owner=${owner:-$(id -un)}
  case $PWD/ in
    /root/*) die \
      "程序在 ${PWD}，只有 root 能进这个目录，而服务不该用 root 运行。把整个目录搬到别处，再在那里运行一次：
./start.sh stop; mv '$PWD' /opt/popbell; cd /opt/popbell" \
      "The program is in $PWD, which only root can enter, and the service should not run as root. Move the whole directory, then run this again there:
./start.sh stop; mv '$PWD' /opt/popbell; cd /opt/popbell" ;;
  esac
  [ "$owner" = root ] && die \
    "数据目录属于 root，而服务不该用 root 运行。先建一个用户，把数据交给它，再运行一次：
useradd --system popbell; chown -R popbell '$dir' .env" \
    "The data belongs to root, and the service should not run as root. Make a user for it, hand the data over, and run this again:
useradd --system popbell; chown -R popbell '$dir' .env"
  say '# 用 root 保存为 /etc/systemd/system/popbell.service，例如：
#   ./start.sh unit > /etc/systemd/system/popbell.service
# 然后换成由它来运行：
#   ./start.sh stop && systemctl enable --now popbell
# 看日志：journalctl -u popbell' '# Save it as root to /etc/systemd/system/popbell.service, for example:
#   ./start.sh unit > /etc/systemd/system/popbell.service
# Then let it take over:
#   ./start.sh stop && systemctl enable --now popbell
# Its log: journalctl -u popbell'
  cat <<END
[Unit]
Description=Popbell
After=network.target

[Service]
User=$owner
WorkingDirectory=$PWD
ExecStart=$(command -v node || echo /usr/bin/node) --env-file=.env --disable-warning=ExperimentalWarning dist/server.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$dir
PrivateTmp=true

[Install]
WantedBy=multi-user.target
END
}

# ---- what to do ----------------------------------------------------------------

command=start
case ${1:-} in
  start | stop | status | logs | backup | unit | help) command=$1; shift ;;
  -h | --help) command=help ;;
esac
[ "$command" = help ] && { usage; exit; }

# What an earlier run has settled.
node= https= browser=
if [ "$(read_env POPBELL_RUNTIME)" = node ]; then
  node=1
else
  has_file docker-compose.https.yml && https=1
  has_file docker-compose.browser.yml && browser=1
fi
url=$(read_env POPBELL_PUBLIC_URL)
url=${url%/}
port=$(read_env POPBELL_PORT)
port=${port:-8787}
old_port=$port

case $command in
  start | unit) ;;
  *) [ -n "$node" ] || check_docker ;;
esac
$command "$@"
