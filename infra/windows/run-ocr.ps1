# 识别服务（拍照识别）守护循环：进程退出 5 秒后重启（由计划任务 LabWorkspace-OCR 开机以 SYSTEM 启动）
# 只监听 127.0.0.1:8002，由网页服务代理；代码在 app\ocr，Python 用独立的 C:\lab-workspace\python-ocr（依赖与标签服务分开）。
# 每张照片起一个子进程识别、识别完即退出，常驻进程本身只占几十 MB。照片不落盘。
$ErrorActionPreference = 'Continue'
$Root = 'C:\lab-workspace'
$log = 'E:\lab-workspace\logs\ocr.log'
# 只取 OCR_ 开头的配置（如 OCR_PORT），数据库口令等不进入该进程
Get-Content "$Root\config\lab.env" | ForEach-Object { if ($_ -match '^\s*(OCR_[A-Z_]+)=(.*)$') { Set-Item "env:$($Matches[1])" $Matches[2] } }
$env:PYTHONIOENCODING = 'utf-8'
Set-Location "$Root\app\ocr"
while ($true) {
  "[$(Get-Date -f 'yyyy-MM-dd HH:mm:ss')] 启动识别服务" | Add-Content -Path $log -Encoding UTF8
  cmd /c "`"$Root\python-ocr\python.exe`" -m ocr.server >> `"$log`" 2>&1"
  "[$(Get-Date -f 'yyyy-MM-dd HH:mm:ss')] 识别服务退出（退出码 $LASTEXITCODE），5 秒后重启" | Add-Content -Path $log -Encoding UTF8
  Start-Sleep -Seconds 5
}
