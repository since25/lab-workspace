# 2026-12-01 统一二维码第一期部署到 windows-wg，补模拟打印机与「记住手机」修正

## What was done

- 部署第一期（`fdcf133`）到 windows-wg：升级前备份 `lab_workspace_20261201_1915.dump`，旧包另存 `incoming\app.prev-qr1-20261201.zip`、`deploy.prev-qr1-20261201`；只上传 `app.zip` 与部署脚本（运行环境依赖未变），一次性 SYSTEM 任务执行 `install.ps1`（日志 `E:\lab-workspace\logs\install_qr1.log`，结果 0），执行迁移 `021_qr_codes.sql`；临时任务与脚本已删除。
- 新增模拟打印机（为不出纸的验收）：标签服务内置打印机标识 `simulate`，排版出图与真打印相同但不发硬件，标签图片随结果返回；网页在印空白码、新建冻存标签、手机重打时把图片显示在页面上，可直接用手机扫屏幕；图片不写进打印记录。
- 修正「记住这台手机」：原来勾选后除设备凭证外还会建一个 7 天完整会话，导致注销设备、改密码在 7 天内不生效，记住的手机也能进后台。改为勾选时只发设备凭证、不建会话；该选项只在从扫码页跳来登录时出现。
- 新增模拟验收流程 `docs/lab-qr-codes-acceptance.md`；同步 `docs/lab-qr-codes.md`、`docs/api-contract.md`、`docs/label-print.md`。

## Testing

- 均在本机（macOS）运行。网页：vitest 22 个文件 197 条全部通过（新增模拟打印空白码、记住手机只发设备凭证 2 条）；`tsc` 通过；eslint 0 错误（4 条警告：3 条既有，1 条为模拟标签图片用 `<img>`，与既有预览图同类）。标签服务：pytest 152 条全部通过（新增模拟打印 1 条）。
- 界面：脱敏预览确认「记住这台手机」只在从扫码页跳来时出现。
- 第一期部署后（`fdcf133`）：`remote-check.sh fdcf133` 全部通过（2 项既有提示：备份任务上次结果代码、web.log 计数）；识别服务 `engine:true`、版本一致；`/q/<码>`、`/l/<码>` 未登录 307 到登录页并带 next；`POST /api/v1/qr/blank` 未登录 401。
- 本次修正的部署结果见下方补记。

## Notes

- Changed files：`apps/labelprint/labelprint/{app.py,config.py}`、`apps/labelprint/tests/test_app.py`；`apps/web/src/app/api/v1/auth/login/route.ts`、`apps/web/src/app/login/page.tsx`、`apps/web/src/app/api/v1/label-print/print/route.ts`、`apps/web/src/lib/qr-print.ts`、`apps/web/src/app/q/shared.tsx`、`apps/web/src/app/(app)/cells/CellsClient.tsx`、`apps/web/src/app/(app)/label-print/LabelPrintClient.tsx`、`apps/web/src/app/globals.css`、`apps/web/src/lib/qr-codes.test.ts`；文档见上；本日志。
- 模拟打印机需要管理员在「管理 → 打印机」新增标识 `simulate`（本次未代为写入线上数据库）。
- Rollback：`app.prev-qr1-20261201.zip` 覆盖 `app.zip`、`deploy.prev-qr1-20261201` 覆盖 `incoming\deploy\` 后重跑 `install.ps1` 回到 `0e3de16`；迁移 021 只增不删，旧版不读新表；回滚前先处理「待补录」细胞（架号为空）。
