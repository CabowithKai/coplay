#!/bin/sh
# 让小门一直开着：开机自己起来，挂了自己再起来。给 VPS 这类不关机的 Linux 机器用（要有 systemd）。
#
# 平时怎么开小门，就把那些开关原样写在前面，只把最后的 node door/server.mjs 换成 sh door/keep.sh：
#
#   sudo DOOR_PUBLIC=https://门牌 DOOR_EYES=api DOOR_EYES_BASE=…… DOOR_EYES_KEY=…… sh door/keep.sh
#
# 它把这些开关存进 /etc/coplay-door.env（只有管理员读得了，因为里面有钥匙），
# 把小门登记成一个叫 coplay-door 的系统服务，马上开起来，最后把小门开门时说的那几行打给你看；
# 开关里带着门牌（DOOR_PUBLIC）的话，连要发给她的安装地址也一并打出来。
#
#   想改开关：带着新的开关再跑一遍（要带全，它是整份换掉的）。什么开关都不带，就照上回存的重开。
#   看小门说了什么：journalctl -u coplay-door -n 50 --no-pager
#   关掉、不再开机自启：sudo sh door/keep.sh off
set -eu

say() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die '要用管理员身份跑：在最前面加 sudo。'
{ command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; } \
  || die '这台机器上没有 systemd，这条命令用不了。把 sh door/keep.sh 换回 nohup node door/server.mjs > door.log 2>&1 & 来开小门。'

NAME=coplay-door
UNIT="/etc/systemd/system/$NAME.service"
KEPT="/etc/$NAME.env"

if [ "${1:-}" = off ]; then
  systemctl disable --now "$NAME" >/dev/null 2>&1 || true
  rm -f "$UNIT"
  systemctl daemon-reload
  say "小门关了，也不会再开机自己起来。开关还留在 $KEPT 里，不要了就删掉它。"
  exit 0
fi

HERE="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$HERE/door/server.mjs" ] || die "没找到 $HERE/door/server.mjs。这条命令要在仓库的文件夹里跑：sh door/keep.sh"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || die '没找到 node。先把 Node 20 或更新的版本装上。'

# 小门以谁的身份跑：用 sudo 的话就是你自己，本来就是管理员的话就是管理员。
WHO="${SUDO_USER:-root}"
HOME_OF="$(getent passwd "$WHO" 2>/dev/null | cut -d: -f6)"
[ -n "$HOME_OF" ] || HOME_OF=/root

# 这回带来的开关（DOOR_ 和 COPLAY_ 开头的）整份存起来；一个都没带，就沿用上回存的。
umask 077
fresh="$(mktemp)"
env | grep -E '^(DOOR|COPLAY)_[A-Z0-9_]+=' > "$fresh" || true
if [ -s "$fresh" ]; then
  mv "$fresh" "$KEPT"
else
  rm -f "$fresh"
  [ -f "$KEPT" ] || : > "$KEPT"
fi
chmod 600 "$KEPT"

PORT="$(sed -n 's/^DOOR_PORT=//p' "$KEPT" | tail -n 1)"
PORT="${PORT:-6005}"

# 这个端口上要是已经有一扇手动开着的小门，先把它关了，换成系统看着的这一扇。
if command -v ss >/dev/null 2>&1; then
  old="$(ss -ltnpH "sport = :$PORT" 2>/dev/null | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -n 1)"
  mine="$(systemctl show -p MainPID --value "$NAME" 2>/dev/null || true)"
  if [ -n "$old" ] && [ "$old" != "$mine" ]; then
    if tr '\0' ' ' < "/proc/$old/cmdline" 2>/dev/null | grep -q 'door/server.mjs'; then
      kill "$old" 2>/dev/null || true
      sleep 1
      say '原来手动开着的那一扇关掉了，换成系统看着的。'
    else
      die "$PORT 端口被别的程序占着（进程号 $old）。换一个端口：在前面加 DOOR_PORT=别的数。"
    fi
  fi
fi

cat > "$UNIT" <<EOF
[Unit]
Description=coplay door
After=network-online.target
Wants=network-online.target

[Service]
User=$WHO
WorkingDirectory=$HERE
Environment=PATH=$HOME_OF/.local/bin:$HOME_OF/.npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
EnvironmentFile=$KEPT
ExecStart=$NODE door/server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$NAME" >/dev/null 2>&1 || true
systemctl restart "$NAME" || die "小门没开起来。看它自己怎么说：journalctl -u $NAME -n 30 --no-pager"

# 等它应声。
up=''
n=0
while [ "$n" -lt 10 ]; do
  if command -v curl >/dev/null 2>&1; then
    [ "$(curl -s -m 3 "http://127.0.0.1:$PORT/health" 2>/dev/null || true)" = ok ] && { up=1; break; }
  else
    systemctl is-active --quiet "$NAME" && [ "$n" -ge 2 ] && { up=1; break; }
  fi
  n=$((n + 1))
  sleep 1
done

say ''
journalctl -u "$NAME" -n 8 --no-pager -o cat 2>/dev/null || true
say ''
if [ -z "$up" ]; then
  die "小门没应声。上面是它自己说的话，多半是哪个开关写错了；改好以后带着开关再跑一遍。"
fi
say '小门开着了。机器重启它会自己起来，挂了也会自己再起来。'

# 门牌和钥匙都有了的话，把安装地址直接打出来：这一行发到她手机上，用浏览器打开就行。
PUBLIC="$(sed -n 's/^DOOR_PUBLIC=//p' "$KEPT" | tail -n 1)"
PREFIX="$(sed -n 's/^DOOR_PREFIX=//p' "$KEPT" | tail -n 1)"
STATE="$(sed -n 's/^DOOR_STATE=//p' "$KEPT" | tail -n 1)"
case "${STATE:-door/state}" in
  /*) KEYFILE="$STATE/key.txt" ;;
  *) KEYFILE="$HERE/${STATE:-door/state}/key.txt" ;;
esac
if [ -n "$PUBLIC" ] && [ -s "$KEYFILE" ]; then
  say ''
  say '安装地址（里面带着钥匙，只发给她）。她在手机的浏览器里打开，照着页面做：'
  say "  ${PUBLIC%/}${PREFIX%/}/install/$(tr -d ' \r\n' < "$KEYFILE")/"
  say ''
fi
say "看它说了什么：journalctl -u $NAME -n 50 --no-pager"
say '想改开关：带着新的开关把这条命令再跑一遍。'
