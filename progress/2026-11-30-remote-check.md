# 2026-11-30 windows-wg 部署后一键体检脚本

## What was done

- 新增 `infra/windows/remote-check.sh`：在开发机上运行，对 windows-wg 做只读检查，不改服务器。
  - 开发机侧：网页端口 3000 是否可达、SSH 是否连通。
  - 服务器侧（经 SSH 以 `-EncodedCommand` 执行 PowerShell，只输出英文 key=value）：`app\VERSION`（可传期望版本比对）、`/api/v1/health`、标签服务 `8080/api/status` 版本与打印机就绪、`LabWorkspace-Web/R/LabelPrint` 任务状态、数据库服务、最近备份时间与备份任务结果、C/E 盘剩余、空闲内存与开机时长、三个日志最近 300 行的报错行数（只计数，不把日志内容带回开发机）。
  - 退出码：0 全部通过（可带提示项）；1 有失败项；2 连不上服务器。
- `docs/deployment.md` 第 5 节补充用法。

## Testing

- `bash -n` 语法检查通过；编码后的远程命令 4728 字符，低于 Windows 命令行 8191 上限，base64 还原后脚本完整。
- 实际运行：当时开发机连不上 windows-wg（SSH 与 3000 端口均超时，ping 无应答），脚本按预期报两项失败并以退出码 2 结束。
- 用模拟的 `ssh`/`curl` 喂入一份服务器输出，核对判定：任务非 Running、备份超 26 小时、磁盘低于 5 GB 判失败；打印机未就绪、日志有报错行、日志缺失判提示；期望版本不符判失败；退出码 1。
- **未验证**：真实服务器上 PowerShell 部分的实际输出（服务器不可达），需服务器恢复连通后跑一次确认。

## Notes

- Changed files：`infra/windows/remote-check.sh`（新增）、`docs/deployment.md`、本文件。
- Rollback：删除 `remote-check.sh` 并撤回 `docs/deployment.md` 中新增的一行；不涉及服务器与数据库。
