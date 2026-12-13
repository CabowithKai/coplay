#!/bin/sh
# 挂门牌：给小门一个带锁的地址（https）。手机上的脚本靠它找到小门，易次元这样的网站也只放带锁的进门。
#
# 不用买域名，不用注册。这台机器在网上本来就有一串数字地址，sslip.io 能把它直接当名字用；
# 锁（证书）由 Caddy 自己去领，到期自己续。Caddy 是别人做的开源程序，这里替你把它装上、配好、看着它把锁领回来。
#
#   sudo sh door/plate.sh              用这台机器自己的地址当名字
#   sudo sh door/plate.sh 你的域名      用你自己的域名（先把它的 A 记录指到这台机器）
#
# 443 已经被别的程序占着（VPS 上跑着代理的常常这样）就不碰它，门牌改用 8443。想自己定：PLATE_PORT=端口。
# 小门不在 6005 上：DOOR_PORT=端口。
# 重跑没有坏处：它只改自己写的那份配置。
set -eu

say() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die '要用管理员身份跑：sudo sh door/plate.sh'

DOOR_PORT="${DOOR_PORT:-6005}"
NAME="${1:-}"
CONF=/etc/caddy/Caddyfile
MARK='# coplay 的门牌（door/plate.sh 写的，重跑会覆盖）'

need() { # 缺了就装：Debian、Ubuntu 上替你装，别的系统请你自己来
  command -v "$1" >/dev/null 2>&1 && return 0
  say "装 $1……"
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null 2>&1 || true
    apt-get install -y -qq "$1" >/dev/null 2>&1 || true
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q "$1" >/dev/null 2>&1 || true
  fi
  command -v "$1" >/dev/null 2>&1
}

need curl || die '没有 curl，也没替你装上。装好它再跑一次。'

# 没给域名：问一问这台机器在网上的地址，点换成横杠，接上 .sslip.io，就是名字。
if [ -z "$NAME" ]; then
  IP=''
  for from in https://api.ipify.org https://ipv4.icanhazip.com https://ifconfig.me/ip; do
    IP="$(curl -4 -fsS -m 8 "$from" 2>/dev/null | tr -d ' \r\n' || true)"
    case "$IP" in
      *[!0-9.]*|'') IP='' ;;
      *.*.*.*) break ;;
      *) IP='' ;;
    esac
  done
  [ -n "$IP" ] || die '没问到这台机器在网上的地址。自己把名字给我：sudo sh door/plate.sh 1-2-3-4.sslip.io（地址里的点换成横杠）'
  NAME="$(printf '%s' "$IP" | tr . -).sslip.io"
fi

need caddy || die 'Caddy 没装上。照 https://caddyserver.com/docs/install 装好，再跑一次。'

holder() { # 谁占着这个端口；没人占就是空的
  command -v ss >/dev/null 2>&1 || return 0
  ss -ltnpH "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -n 1
}

PORT="${PLATE_PORT:-}"
if [ -z "$PORT" ]; then
  who="$(holder 443)"
  case "$who" in
    ''|caddy) PORT=443 ;;
    *) PORT=8443; say "443 被 $who 占着，不碰它，门牌改用 8443。" ;;
  esac
fi
who="$(holder 80)"
case "$who" in
  ''|caddy) ;;
  *) die "80 端口被 $who 占着。锁是从 80 领的，它占着就领不回来：先把它停掉或者挪到别的端口，再跑一次。" ;;
esac

# 这台机器上的 Caddy 要是已经在替别的网站干活，就不动它的配置，把要加的那一段交给你。
BLOCK="$NAME:$PORT {
	reverse_proxy 127.0.0.1:$DOOR_PORT
}"
[ "$PORT" = 443 ] && BLOCK="$NAME {
	reverse_proxy 127.0.0.1:$DOOR_PORT
}"
if [ -f "$CONF" ] && ! grep -qF "$MARK" "$CONF"; then
  bare="$(sed -e 's/#.*//' "$CONF" | tr -s ' \t\n' ' ' | sed -e 's/^ //' -e 's/ $//')"
  case "$bare" in
    ''|':80 { root * /usr/share/caddy file_server }') ;; # 空的，或者刚装上时自带的那一份
    *)
      say "这台机器上的 Caddy 已经有自己的配置了（$CONF），我不动它。"
      say '把下面这一段加进去，再运行 systemctl reload caddy：'
      say ''
      say "$BLOCK"
      [ "$PORT" = 443 ] || { say ''; say "（最上面的全局设置里还要有 https_port $PORT；没有全局设置就在文件开头加一段 { https_port $PORT }）"; }
      exit 0 ;;
  esac
fi

mkdir -p /etc/caddy
{
  say "$MARK"
  [ "$PORT" = 443 ] || printf '{\n\thttp_port 80\n\thttps_port %s\n}\n\n' "$PORT"
  say "$BLOCK"
} > "$CONF"

# 系统自己的防火墙开着的话，替你放行这两个口子。服务商后台的那一道（有的叫安全组）只有你自己能去点。
open() {
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
    ufw allow "$1"/tcp >/dev/null 2>&1 && say "系统防火墙（ufw）放行了 $1。"
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --quiet --permanent --add-port="$1"/tcp && firewall-cmd --quiet --reload && say "系统防火墙（firewalld）放行了 $1。"
  fi
  return 0
}
open 80
open "$PORT"

if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl restart caddy || die 'Caddy 没起来。看它自己怎么说：journalctl -u caddy -n 30 --no-pager'
else
  caddy stop >/dev/null 2>&1 || true
  caddy start --config "$CONF" --adapter caddyfile >/dev/null 2>&1 || die 'Caddy 没起来。运行 caddy run --config /etc/caddy/Caddyfile --adapter caddyfile 看它说什么。'
fi

URL="https://$NAME"
[ "$PORT" = 443 ] || URL="$URL:$PORT"

# 等锁领回来：在自己身上按这个名字敲一下门，证书验得过就是领到了（小门没开时回 502，也算）。
say '等锁领回来（最多一分钟）……'
got=''
n=0
while [ "$n" -lt 30 ]; do
  code="$(curl -s -o /dev/null -m 6 -w '%{http_code}' --resolve "$NAME:$PORT:127.0.0.1" "$URL/health" 2>/dev/null || true)"
  case "$code" in
    ''|000) ;;
    *) got=1; break ;;
  esac
  n=$((n + 1))
  sleep 2
done

if [ -z "$got" ]; then
  say ''
  say '锁没领回来。最常见的原因：80 端口从外面进不来。'
  say "去 VPS 服务商后台的防火墙（有的叫安全组）放行 80 和 $PORT，系统自己另有防火墙的话也要放，然后再跑一次。"
  say 'Caddy 自己怎么说的：journalctl -u caddy -n 30 --no-pager'
  exit 1
fi

say ''
say "门牌挂好了：$URL"
say ''
say '开小门的时候把它告诉小门：'
say "  DOOR_PUBLIC=$URL node door/server.mjs"
say '想让小门一直开着、机器重启也自己起来：把最后的 node door/server.mjs 换成 sh door/keep.sh，别的开关照旧写在前面。'
say ''
say "在手机的浏览器里打开 $URL/health ，看见 ok 就是从外面也进得来。"
say "打不开的话，是 $PORT 这个口子从外面进不来：去服务商后台的防火墙放行它。"
