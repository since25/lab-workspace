# 2026-12-02 统一二维码第一期验收问题修正部署到 windows-wg（f6ef865）

## What was done

- 本机提交 `f6ef865`（打印入口、扫码页新建盒子、拍盒子码识别、贴管小码，见 `2026-12-02-lab-qr-codes-acceptance-fixes.md`），打包后部署到 windows-wg：线上 `5e574df` → `f6ef865`（服务器时间 2026-12-03 14:12–14:14）。
- 升级前手动备份 `E:\lab-workspace\backups\lab_workspace_20261203_1412.dump`（392,256 字节），安装脚本另备份 `labelprint_20261203_1413.db`；旧包另存 `incoming\app.prev-qrfix-5e574df.zip` 与 `deploy.prev-qrfix-5e574df`。
- 上传 app.zip（SHA256 前 16 位 `847532699f0bebff`）、部署脚本，以及新的识别依赖包 `runtime\ocr-packages-ca3ddb3d.zip`（新增 zxing-cpp，SHA256 前 16 位 `e0f2a69a8576f94e`），两端校验一致。一次性 SYSTEM 任务 `LabWorkspace-DeployQrFix` 执行 install.ps1（日志 `E:\lab-workspace\logs\install_qrfix.log`，约 1 分钟，LastTaskResult=0）：重装识别依赖，无数据库变更（数据库结构已是最新）；临时任务与脚本已删除。

## Testing

- `remote-check.sh f6ef865` 全部通过（1 项既有提示：web.log 含报错的行数，均为部署前的记录）；网页、标签打印、识别服务版本均为 `f6ef865`，识别服务 engine true。
- 服务器识别用的 Python 能导入 zxingcpp 与 OpenCV（5.1.0），`python-ocr\packages.txt` 为 `ocr-packages-ca3ddb3d.zip`。
- 服务器上直接调用识别服务 `/qr`，用一张斜拍、模糊的小码测试图（上一版只用 OpenCV 时认不出），返回正确网址；测试图已删除。
- 新版启动后 web.log 无报错。
- 未验证：登录后的新界面（扫码页新建盒子、标签打印页「空白码」、冰箱页打印按钮）没有在线上实际操作；小码贴 EP 管、拍实物盒子码需用户用真标签机验收（`docs/lab-qr-codes-acceptance.md` 场景 1、3）。

## Notes

- Changed files：本日志；仓库外 `../myserver/windows-wg.md`。
- Rollback：`app.prev-qrfix-5e574df.zip` 覆盖 `incoming\app.zip`、`deploy.prev-qrfix-5e574df` 覆盖 `incoming\deploy\` 后重跑 install.ps1 回到 `5e574df`；识别依赖新包向下兼容（旧代码不用 zxing），不必回退；无数据库变更。
