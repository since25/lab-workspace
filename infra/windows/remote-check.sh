#!/bin/bash
# 部署后一键体检：在开发机（macOS）上对 windows-wg 做只读检查，不改服务器上的任何东西。
# 用法：bash infra/windows/remote-check.sh [期望版本]
#   期望版本：可选，例如 5331c7d；给了就要求线上 app\VERSION 与之相同，不给只显示线上版本。
# 依赖：~/.ssh/config 里的 Host windows-wg，以及 WireGuard 隧道已连通。
# 退出码：0 = 全部通过（可能有提示项）；1 = 有失败项；2 = 连不上服务器。
set -uo pipefail

HOST=windows-wg
ADDR=192.168.7.5
WEB_PORT=3000
EXPECT="${1:-}"

FAIL=0
WARN=0
pass() { printf '  \033[32m通过\033[0m  %s\n' "$1"; }
fail() { printf '  \033[31m失败\033[0m  %s\n' "$1"; FAIL=$((FAIL + 1)); }
warn() { printf '  \033[33m提示\033[0m  %s\n' "$1"; WARN=$((WARN + 1)); }

echo "== windows-wg 体检  $(date '+%F %T')"

# ---------- 1. 从开发机看：网络与网页端口 ----------
echo "-- 网络"
if curl -s -m 8 -o /dev/null "http://$ADDR:$WEB_PORT/api/v1/health"; then
  pass "开发机能访问网页 http://$ADDR:$WEB_PORT"
else
  fail "开发机访问不到网页 http://$ADDR:$WEB_PORT（WireGuard 未连通、服务器关机或网页服务未启动）"
fi
if ! ssh -o ConnectTimeout=10 -o BatchMode=yes "$HOST" "exit" 2>/dev/null; then
  fail "SSH 连不上 $HOST，其余检查跳过"
  echo "== 结论：连不上服务器"
  exit 2
fi
pass "SSH 已连通"

# ---------- 2. 在服务器上只读采集，输出纯英文 key=value，避免控制台编码问题 ----------
read -r -d '' PS_SCRIPT <<'PS'
$ErrorActionPreference = 'SilentlyContinue'
function O($k, $v) { Write-Output "$k=$v" }
$root = 'C:\lab-workspace'; $logs = 'E:\lab-workspace\logs'
$v = Get-Content "$root\app\VERSION" -Raw; if ($v) { O version $v.Trim() } else { O version missing }
try { $h = Invoke-RestMethod -UseBasicParsing -TimeoutSec 10 'http://127.0.0.1:3000/api/v1/health'; O health "$($h.status),$($h.db),$($h.r_engine)" } catch { O health unreachable }
try { $lp = Invoke-RestMethod -UseBasicParsing -TimeoutSec 10 'http://127.0.0.1:8080/api/status'; O lp_version $lp.version; O lp_ready $lp.ready } catch { O lp_version unreachable }
foreach ($t in 'Web', 'R', 'LabelPrint') { $s = (Get-ScheduledTask -TaskName "LabWorkspace-$t").State; if (-not $s) { $s = 'missing' }; O "task_$t" $s }
$bi = Get-ScheduledTaskInfo -TaskName 'LabWorkspace-Backup'; if ($bi) { O backup_result $bi.LastTaskResult } else { O backup_result missing }
$f = Get-ChildItem 'E:\lab-workspace\backups\*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($f) { O backup_age_h ([int]((Get-Date) - $f.LastWriteTime).TotalHours); O backup_kb ([int]($f.Length / 1KB)) } else { O backup_age_h none }
$pg = (Get-Service 'lab-workspace-postgresql').Status; if (-not $pg) { $pg = 'missing' }; O pg $pg
foreach ($d in 'C', 'E') { $dr = Get-PSDrive $d; if ($dr) { O "disk_$d" ([math]::Round($dr.Free / 1GB, 1)) } }
$os = Get-CimInstance Win32_OperatingSystem; O mem_free_mb ([int]($os.FreePhysicalMemory / 1KB)); O uptime_h ([int]((Get-Date) - $os.LastBootUpTime).TotalHours)
foreach ($n in 'web', 'r-engine', 'labelprint') { $p = "$logs\$n.log"; if (Test-Path $p) { $c = @(Get-Content $p -Tail 300 | Select-String -Pattern '\b(error|exception|fatal)\b').Count; O "log_$n" $c } else { O "log_$n" missing } }
PS

# Windows 的 ssh 默认走 cmd.exe，整条命令行上限 8191 字符；用 -EncodedCommand 免去引号转义
ENC=$(printf '%s' "$PS_SCRIPT" | iconv -f UTF-8 -t UTF-16LE | base64 | tr -d '\n')
if [ ${#ENC} -gt 7800 ]; then
  echo "内部错误：远程检查脚本过长（${#ENC} 字符），超过 Windows 命令行上限" >&2
  exit 1
fi
RAW=$(ssh -o ConnectTimeout=10 -o BatchMode=yes "$HOST" "powershell -NoProfile -NonInteractive -EncodedCommand $ENC" 2>/dev/null | tr -d '\r')
get() { printf '%s\n' "$RAW" | sed -n "s/^$1=//p" | head -1; }

# ---------- 3. 判定 ----------
echo "-- 版本"
VER=$(get version)
if [ -z "$VER" ] || [ "$VER" = missing ]; then
  fail "读不到 C:\\lab-workspace\\app\\VERSION"
elif [ -n "$EXPECT" ] && [ "$VER" != "$EXPECT" ]; then
  fail "线上版本 $VER，期望 $EXPECT"
else
  pass "线上版本 $VER"
fi

echo "-- 服务"
HEALTH=$(get health)
if [ "$HEALTH" = "ok,True,True" ]; then
  pass "网页健康检查：网页、数据库、分析服务均正常"
else
  fail "网页健康检查异常（status,db,r_engine = ${HEALTH:-无输出}），看 E:\\lab-workspace\\logs\\web.log、r-engine.log"
fi
LPV=$(get lp_version)
if [ "$LPV" = unreachable ] || [ -z "$LPV" ]; then
  fail "标签打印服务无应答，看 E:\\lab-workspace\\logs\\labelprint.log"
elif [ "$LPV" != "$VER" ]; then
  fail "标签打印服务版本 $LPV 与网页版本 $VER 不一致"
else
  pass "标签打印服务版本一致"
fi
[ "$(get lp_ready)" = True ] && pass "标签打印机就绪" || warn "标签打印机未就绪（没开机或缺纸时常见，不影响网页）"
for t in Web R LabelPrint; do
  S=$(get "task_$t")
  [ "$S" = Running ] && pass "计划任务 LabWorkspace-$t 运行中" || fail "计划任务 LabWorkspace-$t 状态：${S:-无输出}"
done
PG=$(get pg)
[ "$PG" = Running ] && pass "数据库服务运行中" || fail "数据库服务状态：${PG:-无输出}"

echo "-- 备份"
AGE=$(get backup_age_h)
if [ "$AGE" = none ] || [ -z "$AGE" ]; then
  fail "E:\\lab-workspace\\backups 下没有备份文件"
elif [ "$AGE" -gt 26 ]; then
  fail "最近一次备份在 $AGE 小时前（每天 02:30 应自动备份）"
else
  pass "最近一次备份在 $AGE 小时前，$(get backup_kb) KB"
fi
BR=$(get backup_result)
[ "$BR" = 0 ] && pass "备份任务上次结果正常" || warn "备份任务上次结果代码：${BR:-无输出}"

echo "-- 资源"
for d in C E; do
  G=$(get "disk_$d")
  if [ -z "$G" ]; then warn "读不到 $d 盘剩余空间"
  elif awk "BEGIN{exit !($G < 5)}"; then fail "$d 盘只剩 $G GB"
  else pass "$d 盘剩余 $G GB"; fi
done
MEM=$(get mem_free_mb)
[ -n "$MEM" ] && [ "$MEM" -lt 800 ] && warn "空闲内存只有 $MEM MB（纳米孔分析高峰约需 2.2 GB）" || pass "空闲内存 ${MEM:-?} MB，已开机 $(get uptime_h) 小时"

echo "-- 日志（最近 300 行中含 error / exception / fatal 的行数，只计数不显示内容）"
for n in web r-engine labelprint; do
  C=$(get "log_$n")
  if [ "$C" = missing ] || [ -z "$C" ]; then warn "$n.log 不存在"
  elif [ "$C" -gt 0 ]; then warn "$n.log：$C 行，需要时到服务器上查看（r-engine.log 加载 R 包时会列出含 error 的函数名，属正常）"
  else pass "$n.log 无报错"; fi
done

echo
if [ "$FAIL" -gt 0 ]; then
  echo "== 结论：$FAIL 项失败，$WARN 项提示"
  exit 1
fi
echo "== 结论：全部通过（$WARN 项提示）"
