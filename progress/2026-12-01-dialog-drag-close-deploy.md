# 2026-12-01 弹层拖选误关闭修复部署到 windows-wg

## What was done

- 把 `b913e5b`（7 处弹层遮罩改为按下时判断关闭）部署到 windows-wg，线上版本 `31107be` → `d8ca074`。`d8ca074` 是其后的一次仅文档提交，文档不进安装包，安装包版本号取 HEAD。
- 升级前备份数据库 `lab_workspace_20261201_1957.dump`，旧包另存 `incoming\app.prev-dialogdrag-20261201_1957.zip` 与 `deploy.prev-dialogdrag-20261201_1957`；只上传 `app.zip` 与部署脚本，一次性 SYSTEM 任务执行 `install.ps1`（日志 `E:\lab-workspace\logs\install_dialogdrag.log`，结果 0），无数据库变更；临时任务与脚本已删除。
- 服务器操作记录追加在 `../myserver/windows-wg.md`。

## Testing

- 部署前 `remote-check.sh 31107be` 全部通过；部署后 `remote-check.sh d8ca074` 全部通过（2 项既有提示：备份任务上次结果代码、web.log 计数）。
- 安装日志依次出现网页、标签打印、识别服务已启动，版本均为 `d8ca074`；健康接口 `{"status":"ok","db":true,"r_engine":true}`；识别服务 engine true。
- app.zip 两端 SHA256 前 16 位一致（`89e293f9b4ca77ac`）；线上网页静态文件中遮罩关闭写法 7 处均为按下判断、旧写法 0 处。
- 未验证：没有在线上登录后实际操作弹层（界面行为的实测只在本机做过，见 `2026-12-01-dialog-drag-close.md`）。

## Notes

- 打包时 `next build` 第一次因 Next.js 已知安全漏洞提示直接退出、未产出安装包，重跑后成功；漏洞本身未处理（既有 ISSUE-004）。
- Changed files：本日志；仓库外 `../myserver/windows-wg.md`。
- Rollback：`app.prev-dialogdrag-20261201_1957.zip` 覆盖 `app.zip`、`deploy.prev-dialogdrag-20261201_1957` 覆盖 `incoming\deploy\` 后重跑 `install.ps1` 回到 `31107be`。
