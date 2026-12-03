# 标签打印节点：把 windows-wg 标签服务发来的打印机指令原样交给本机打印队列（RAW）。
# 只用系统自带的 PowerShell 5.1 + .NET，不装任何依赖。由计划任务 LabLabelNode 以 SYSTEM 身份开机启动。
#   GET  /ping                         -> {"ok":true,"version":...}（不需口令，安装自检用）
#   GET  /status?printer=<队列名>       -> {"status","jobs","ready","reason","notes"}
#   POST /print?printer=<队列名>&doc=<名> 请求体为原始字节 -> {"job":<作业号>}
# 除 /ping 外都要带请求头 X-Node-Token；来源地址须在 config.json 的 allow 列表里（防火墙之外再挡一层）。
$ErrorActionPreference = 'Stop'
$Version = '2026-12-03'
$Home_ = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfg = Get-Content (Join-Path $Home_ 'config.json') -Raw | ConvertFrom-Json
$Port = if ($cfg.port) { [int]$cfg.port } else { 9101 }
$Allow = @($cfg.allow) + @('127.0.0.1', '::1')
$LogPath = Join-Path $Home_ 'node.log'
$MaxBody = 5MB

function Log($msg) {
  try {
    if ((Test-Path $LogPath) -and (Get-Item $LogPath).Length -gt 1MB) { Move-Item $LogPath "$LogPath.1" -Force }
    Add-Content -Path $LogPath -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $msg) -Encoding UTF8
  } catch {}
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LabRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct PRINTER_INFO_2 {
    public string pServerName, pPrinterName, pShareName, pPortName, pDriverName, pComment, pLocation;
    public IntPtr pDevMode; public string pSepFile, pPrintProcessor, pDatatype, pParameters;
    public IntPtr pSecurityDescriptor; public uint Attributes, Priority, DefaultPriority, StartTime, UntilTime, Status, cJobs, AveragePPM;
  }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern int StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr h, byte[] buf, int count, out int written);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetPrinter(IntPtr h, int level, IntPtr buf, int size, out int needed);

  static IntPtr Open(string name) {
    IntPtr h;
    if (!OpenPrinter(name, out h, IntPtr.Zero)) throw new Exception("打不开打印队列「" + name + "」（错误 " + Marshal.GetLastWin32Error() + "）");
    return h;
  }
  public static int Send(string name, string doc, byte[] data) {
    IntPtr h = Open(name);
    try {
      int job = StartDocPrinter(h, 1, new DOCINFO { pDocName = doc, pDataType = "RAW" });
      if (job <= 0) throw new Exception("StartDocPrinter 失败（错误 " + Marshal.GetLastWin32Error() + "）");
      StartPagePrinter(h);
      int written;
      bool ok = WritePrinter(h, data, data.Length, out written);
      EndPagePrinter(h);
      EndDocPrinter(h);
      if (!ok || written != data.Length) throw new Exception("写入打印队列失败（已写 " + written + "/" + data.Length + "）");
      return job;
    } finally { ClosePrinter(h); }
  }
  public static uint[] Info(string name) {
    IntPtr h = Open(name);
    try {
      int needed; GetPrinter(h, 2, IntPtr.Zero, 0, out needed);
      IntPtr buf = Marshal.AllocHGlobal(needed);
      try {
        if (!GetPrinter(h, 2, buf, needed, out needed)) throw new Exception("GetPrinter 失败（错误 " + Marshal.GetLastWin32Error() + "）");
        var pi = (PRINTER_INFO_2)Marshal.PtrToStructure(buf, typeof(PRINTER_INFO_2));
        return new uint[] { pi.Status, pi.Attributes, pi.cJobs };
      } finally { Marshal.FreeHGlobal(buf); }
    } finally { ClosePrinter(h); }
  }
}
'@

# 与 labelprint/printer.py 同一套判断：阻断性故障决定 ready，正常工作阶段和提示只进 notes
$Blocking = [ordered]@{ 0x1 = '打印机被暂停'; 0x2 = '打印机报错'; 0x4 = '正在删除作业'; 0x8 = '卡纸'; 0x10 = '缺纸或缺标签'; 0x40 = '纸张异常'; 0x80 = '打印机离线'; 0x800 = '出纸槽已满'; 0x1000 = '打印机不可用'; 0x40000 = '缺色带'; 0x80000 = '页面处理失败'; 0x100000 = '需要人工处理'; 0x200000 = '打印机内存不足'; 0x400000 = '舱门未关闭'; 0x800000 = '打印服务器状态未知' }
$Notice = [ordered]@{ 0x100 = '正在通信'; 0x200 = '忙碌'; 0x400 = '正在打印'; 0x2000 = '等待中'; 0x4000 = '正在处理'; 0x8000 = '正在初始化'; 0x10000 = '正在预热'; 0x1000000 = '节能模式'; 0x20000 = '色带余量偏低'; 0x20 = '等待手动进纸' }

function Get-QueueStatus($name) {
  $info = [LabRawPrinter]::Info($name)
  $code = [uint32]$info[0]; $attr = [uint32]$info[1]
  $reasons = @($Blocking.Keys | Where-Object { $code -band $_ } | ForEach-Object { $Blocking[$_] })
  if ($attr -band 0x400) { $reasons += '打印机处于脱机状态（已断开或未开机）' }
  $notes = @($Notice.Keys | Where-Object { $code -band $_ } | ForEach-Object { $Notice[$_] })
  @{ status = $code; jobs = [int]$info[2]; ready = ($reasons.Count -eq 0); reason = ($reasons -join '；'); notes = ($notes -join '；') }
}

function Reply($ctx, [int]$code, $obj) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Compress))
  $ctx.Response.StatusCode = $code
  $ctx.Response.ContentType = 'application/json; charset=utf-8'
  $ctx.Response.ContentLength64 = $bytes.Length
  $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  $ctx.Response.Close()
}

$listener = New-Object Net.HttpListener
$listener.Prefixes.Add("http://+:$Port/")
$listener.Start()
Log "节点已启动，端口 $Port，版本 $Version"

while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $req = $ctx.Request
  $ip = $req.RemoteEndPoint.Address.ToString()
  try {
    $path = $req.Url.AbsolutePath.TrimEnd('/')
    if ($path -eq '/ping') { Reply $ctx 200 @{ ok = $true; version = $Version }; continue }
    if ($Allow -notcontains $ip) { Log "拒绝来源 $ip"; Reply $ctx 403 @{ error = "来源 $ip 不在允许列表" }; continue }
    if ($req.Headers['X-Node-Token'] -ne $cfg.token) { Log "口令错误，来源 $ip"; Reply $ctx 401 @{ error = '口令不对' }; continue }
    $printer = $req.QueryString['printer']
    if (-not $printer) { Reply $ctx 400 @{ error = '缺少 printer 参数' }; continue }
    if ($path -eq '/status' -and $req.HttpMethod -eq 'GET') {
      Reply $ctx 200 (Get-QueueStatus $printer)
    } elseif ($path -eq '/print' -and $req.HttpMethod -eq 'POST') {
      if ($req.ContentLength64 -le 0 -or $req.ContentLength64 -gt $MaxBody) { Reply $ctx 400 @{ error = '作业为空或超过 5 MB' }; continue }
      $ms = New-Object IO.MemoryStream
      $req.InputStream.CopyTo($ms)
      $data = $ms.ToArray()
      $doc = if ($req.QueryString['doc']) { $req.QueryString['doc'] } else { 'labelprint' }
      $job = [LabRawPrinter]::Send($printer, $doc, $data)
      Log "已送出作业 $job → $printer（$($data.Length) 字节，来源 $ip）"
      Reply $ctx 200 @{ job = $job }
    } else {
      Reply $ctx 404 @{ error = '没有这个接口' }
    }
  } catch {
    $msg = $_.Exception.Message
    if ($_.Exception.InnerException) { $msg = $_.Exception.InnerException.Message }
    Log "出错：$msg"
    try { Reply $ctx 500 @{ error = $msg } } catch {}
  }
}
