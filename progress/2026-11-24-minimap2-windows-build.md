# 2026-11-24 交叉编译 Windows 版 minimap2 并接进安装包

## What was done

- 开发机安装 Homebrew `mingw-w64`（14.0.0，GCC 16.2）。
- 新增 `infra/windows/build-minimap2.sh`：从官方 GitHub 取 minimap2 2.31（与开发机 Homebrew 版本一致）与 zlib 1.3.1 源码，核对固定的 SHA-256（zlib 摘要与官方公布值一致），静态链接出单个 `dist/minimap2/minimap2.exe`（688 KB）与许可证；已编好则跳过。
- `build-bundle.sh`：打包分析服务时调用上面的脚本，把 `minimap2.exe` 与 `LICENSE-minimap2.txt` 放进 `app.zip` 的 `r-engine\bin\`。随 app.zip 走，每次升级自动覆盖，`install.ps1` 不用改。
- `run-r.ps1`：`lab.env` 没设 `EDITR_MINIMAP2` 时自动指向 `app\r-engine\bin\minimap2.exe`（保留 UTF-8 BOM）。
- 文档：`docs/deployment.md` 第 2、8 节，`apps/r-engine/README.md`。

## Testing

- `minimap2.exe`：PE32+ x86-64 控制台程序；导入表只有 `KERNEL32.dll` 与 `api-ms-win-crt-*`（Windows 10 自带的 UCRT），不依赖 pthread / zlib 的 dll。
- 核对 minimap2 源码：`kseq.h` 会去掉行尾 `\r`，R 在 Windows 上写出的 CRLF 文件能正确读；源码对 WIN32 有专门适配。
- `bash -n` 检查两个 shell 脚本通过；`run-r.ps1` 的 BOM 保留；`dist/` 被 `.gitignore` 忽略，exe 不进仓库。
- 未验证：exe 在 windows-wg 上实际运行（本机没有 Windows / wine）；整个安装包重新打包；纳米孔分析在服务器上的端到端结果与内存占用。

## Notes

- Changed files：新增 `infra/windows/build-minimap2.sh`；`infra/windows/{build-bundle.sh,run-r.ps1}`、`docs/deployment.md`、`apps/r-engine/README.md`。
- 未提交、未部署。
- Rollback：删除 `build-minimap2.sh`，还原 `build-bundle.sh` / `run-r.ps1` / 两份文档；无数据库变化。`brew uninstall mingw-w64` 可移除开发机工具（约 1.4 GB）。
