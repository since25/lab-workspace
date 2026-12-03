# 安装 / 升级标签打印节点（需管理员）。可重复运行。
#   powershell -ExecutionPolicy Bypass -File install-node.ps1 -Token <口令> -Allow 10.129.2.154
# 做的事：把 label-node.ps1 放到 C:\ProgramData\LabLabelNode，写 config.json（口令只存这里，
# 目录只许 SYSTEM 与管理员组访问），建开机自启的计划任务 LabLabelNode（SYSTEM），
# 防火墙只对 -Allow 的地址开放端口，最后自检 /ping。
param(
  [Parameter(Mandatory = $true)][string]$Token,
  [string[]]$Allow = @('10.129.2.154'),
  [int]$Port = 9101
)
$ErrorActionPreference = 'Stop'
# 经 -File 调用时「a,b」会作为一个字符串传进来，这里拆开
$Allow = @($Allow | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$Dir =Join-Path $env:ProgramData 'LabLabelNode'
$TaskName = 'LabLabelNode'
$Src = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'label-node.ps1'

Write-Host "[1/5] 停掉旧节点…"
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like "*LabLabelNode\label-node.ps1*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Write-Host "[2/5] 写入程序与配置到 $Dir…"
New-Item -ItemType Directory -Force $Dir | Out-Null
icacls $Dir /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' /grant '*S-1-5-32-544:(OI)(CI)F' /C /Q | Out-Null
Copy-Item $Src (Join-Path $Dir 'label-node.ps1') -Force
@{ token = $Token; allow = $Allow; port = $Port } | ConvertTo-Json | Set-Content (Join-Path $Dir 'config.json') -Encoding UTF8

Write-Host "[3/5] 计划任务 $TaskName（SYSTEM，开机启动，异常退出 1 分钟后重启）…"
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Dir\label-node.ps1`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null

Write-Host "[4/5] 防火墙：端口 $Port 只对 $($Allow -join ', ') 开放…"
Get-NetFirewallRule -Name 'LabLabelNode-In' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name 'LabLabelNode-In' -DisplayName "LabLabelNode $Port" -Direction Inbound -Protocol TCP -LocalPort $Port -RemoteAddress $Allow -Action Allow -Profile Any | Out-Null

Write-Host "[5/5] 启动并自检…"
Start-ScheduledTask -TaskName $TaskName
$ok = $false
foreach ($i in 1..15) {
  Start-Sleep -Seconds 1
  try { $r = Invoke-RestMethod "http://127.0.0.1:$Port/ping" -TimeoutSec 2; if ($r.ok) { $ok = $true; break } } catch {}
}
if ($ok) { Write-Host "标签打印节点已启动（版本 $($r.version)，端口 $Port）" -ForegroundColor Green }
else { Write-Host "节点没有响应，看日志 $Dir\node.log" -ForegroundColor Red; exit 1 }
