# 2026-12-01 统一二维码第二期：试剂档案（分支 feat/reagents）

## What was done

- 数据库迁移 `022_reagents.sql`：品种 `reagent_products`（货号可选；有货号按「品牌 + 货号」唯一，没货号按「名称 + 品牌 + 规格」唯一）、组分 `reagent_components`、实物 `reagent_items`（一盒 / 一瓶一条，状态未开封 / 在用 / 用完，可关联冰箱盒子与采购记录）、附件 `reagent_attachments`；码表可绑定 `reagent_item` 并新增 `component_id`（组分管码）。
- 网页「库存 → 试剂档案」：品种列表与搜索（含组分编号）；新建 / 修改品种与组分（组分按编号保留，组分管码不失效），新建时可从部门采购记录带入；附件上传（PDF / Word / Excel / 图片，≤20 MB，校验文件头）、下载、删除（只做标记，满 30 天后在下次上传时清理）；入库 / 登记配制 N 盒（时间不填按服务器当前时间，可选放进盒子、关联采购记录、同时打印码）；实物开封 / 用完 / 撤销用完、打印实物码与组分管码。
- 扫码：空白码可「登记为试剂（一瓶）」——先选已有品种、采购记录或新建，再填时间与有效期，登记后直接提示去扫盒子码放入；试剂扫码页显示品种、本瓶时间与经手人、有效期、开封、位置、组分（组分管码定位到该组分）、附件（手机直接打开或下载），可开封、用完、放到盒子、重打标签、作废。
- 扫盒子码放入扩展到试剂（试剂公用，任何登录成员都能放；用完的不提示）。
- 安装与备份：`lab.env` 缺项时补 `LAB_FILES_DIR=E:\lab-workspace\files` 并建目录；每日备份把该目录 robocopy 镜像到 `backups\files`。
- 文档：`docs/lab-qr-codes.md`（状态与实现调整）、`api-contract.md`、`data-model.md`、`architecture.md`、`deployment.md`、`label-print.md`；脱敏预览脚本加入试剂示例（`/q/RGITEMA`、`/q/RGCOMPA`、`/reagents`、`/reagents/1`）。

## Testing

- 均在本机（macOS）运行。网页：vitest 23 个文件 206 条全部通过；新增 `reagents.test.ts` 9 条，用内存 Postgres 跑全部迁移后测真实 SQL：品种与组分建改、货号 / 名称查重、组分编号搜索、修改后组分编号不变；采购匹配排序（本人、近期在前）；入库 2 盒各一码并模拟打印、开封记今天、组分管码与实物码不同且扫码定位组分、同一组分重打码不变；有实物不能删品种、别人入库的不能删；附件扩展名与文件头一致校验、上传 / 下载（PDF inline）/ 删除权限 / 30 天后清理文件；空白码登记新建自配试剂（时间默认现在、经手人本人）→ 扫盒子提示放入 → 放入后位置正确；选已有品种带采购记录与指定时间；用完的不再提示放入。
- `tsc --noEmit` 通过；eslint 0 错误（4 条既有警告）；`next build` 成功，含 `/reagents`、`/reagents/[id]` 与 `/api/v1/reagents/*`。
- 界面：脱敏预览在手机尺寸看了试剂扫码页、组分管码页（组分行高亮）、「登记为试剂」候选（已有品种、采购记录、新建）；电脑尺寸看了品种详情页与入库对话框；控制台无报错。
- 未验证：Windows 上附件目录写入与 robocopy 镜像（备份脚本改动只在本机读过，未在 windows-wg 执行）；真实采购数据的匹配效果；手机上打开 Word / Excel 附件。
- 本机构建前把工作区的 `node_modules` 从符号链接换成主目录的写时复制副本（Turbopack 不跟随工作区外的符号链接），不进版本库。

## Notes

- Changed files：`db/migrations/022_reagents.sql`（新增）；`apps/web/src/lib/{reagents.ts,reagents.test.ts}`（新增）、`apps/web/src/lib/{qr.ts,qr-targets.ts,qr-place.ts}`；`apps/web/src/app/api/v1/reagents/`（新增）、`apps/web/src/app/api/v1/qr/[code]/{route.ts,bind/route.ts,carry/route.ts}`、`apps/web/src/app/api/v1/freezer/containers/[id]/scan/route.ts`；`apps/web/src/app/(app)/reagents/`（新增）、`apps/web/src/app/(app)/TopBar.tsx`、`apps/web/src/app/q/[code]/QrClient.tsx`；`apps/web/scripts/serve-qr-ui.mjs`；`infra/windows/{install.ps1,backup.ps1}`；文档见上；本日志。
- 与设计稿的差异：暂不在「标签打印」页加「试剂」来源（试剂码在试剂档案页生成与打印）；扫码登记只新建品种、不填组分。
- 部署：需新 `app.zip` 与部署脚本（`install.ps1`、`backup.ps1` 有改动），运行环境依赖未变；安装时执行迁移 022、补 `LAB_FILES_DIR` 并建 `E:\lab-workspace\files`。合并与部署需另行确认。
- Rollback：未合并前删除分支即可；已部署则重装上一版 `app.zip` 与 `deploy\`。迁移 022 只新增表与列（并放宽 `qr_codes.target_kind`），旧版不读；回滚前若已有试剂码，旧版扫这些码会报错，需先停用。
