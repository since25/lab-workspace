# 2026-12-01 统一二维码第一期（docs/lab-qr-codes.md）

## What was done

- 数据库迁移 `021_qr_codes.sql`（用户已确认）：码表 `qr_codes`；细胞冻存新增活率 `viability`、补录状态 `entry_status`（待补录时架号/层可空，在库时必须有）；手机设备凭证 `device_tokens`；电脑扫码登录 `login_qr_requests`；扫盒子码放入 `qr_pending_place`。
- 统一码入口 `/q/<短码>`（7 位，不含 0 O 1 I L）：
  - 空白码可绑定为盒子（自己的或公共盒）、冰箱样品（自己的）、新建或关联细胞批次；
  - 盒子码打开原盒子页；样品码显示样品详情，可取出、换盒；别人的样品只显示主人；
  - 细胞码：待补录时显示补录表单，在库时显示详情、取出 N 支、取用记录（谁、哪天、几支）；冻存人默认本人；
  - 作废（绑定人或管理员）。
- 扫盒子码一键放入：样品激活后 10 分钟内，扫到能存入的其他盒子时，盒子页顶部提示「放进这个盒子？」；另有【拍盒子码】，照片经本机识别服务（OpenCV）解码。
- 打印：标签打印页新增【印空白码】；细胞冻存页新增【新建冻存标签】（建待补录批次 + 一张码，同码打 N 份）；扫码页【重打标签】（同一张码，文字取最新）；「二维码 + 文字」模板开放给冰箱样品与细胞冻存，盒子标签改为 `/q/<短码>`（旧 `/f/b/<编号>` 继续有效）。
- 登录：手机登录页「记住这台手机」发设备凭证（最后一次使用起 180 天，一个账号可多张），只能用于扫码与登记；账号页「我的设备」可逐个注销；改密码、重置密码、停用账号时全部失效；管理员可「注销手机」。电脑登录页默认显示扫码登录码（2 分钟），手机确认后电脑进入；设备凭证超过 30 天没输密码时确认前要输密码。
- 细胞冻存页：显示活率、待补录标记与「只看待补录」筛选；网页填上位置也视为补录完成；导出多「活率」列。
- 新增网页依赖 `qrcode-generator@2.0.4`（MIT，无其他依赖），只用于电脑登录页画登录码。
- 文档：`docs/lab-qr-codes.md`（状态改为第一期待验收）、`docs/api-contract.md`、`docs/data-model.md`、`docs/label-print.md`、`docs/architecture.md`。新增脱敏界面预览 `apps/web/scripts/serve-qr-ui.mjs`。

## Testing

- 均在本机（macOS）运行（本项目允许本机跑测试）。
- 网页：vitest 22 个文件 195 条全部通过；新增 `qr-codes.test.ts` 14 条，用内存 Postgres（PGlite）跑全部迁移后测真实 SQL：空白码绑定与权限、样品可见范围、作废权限、细胞「占位 → 补录 → 换人取出 → 取用记录」、在库必须有位置的约束、扫盒子码放入、电脑扫码登录（secret 不对被拒、只能领取一次、设备凭证久未输密码要求密码、拒绝后不登录）。`freezer-box-routes.test.ts` 按新码地址与模板规则更新。
- `tsc --noEmit` 通过；eslint 0 错误（3 条既有警告）；`next build` 成功，路由含 `/q/[code]`、`/l/[code]` 与 `/api/v1/qr/*`、`/api/v1/auth/qr-login/*`。构建仍提示 Next.js 版本有已知安全漏洞（既有 ISSUE-004，本次未处理）。
- 识别服务：pytest 9 通过、1 跳过（完整文字识别需 RapidOCR，本机临时环境未装）；新增的真实二维码解码测试（segno 生成 → OpenCV 解出）通过。
- 界面：脱敏预览在 375×812 手机尺寸下走通细胞补录 → 在库详情 → 取出、空白码绑定选项、盒子页「放进这个盒子？」→ 放入、手机确认电脑登录；电脑尺寸登录页默认显示扫码登录码；控制台无报错。据此把扫码页的「修改 / 重打标签 / 作废」移出底部操作条（原来四个按钮挤在一行会换行）。
- 未验证：真实数据库与 windows-wg 上的端到端；实物打印空白码、冻存标签、EP 管标签与手机扫码距离；真实手机上相机 / 微信两个入口的设备凭证；拍盒子码在真实照片上的解码效果。按设计稿第 10 节完整流程在 windows-wg 实物验收。

## Notes

- Changed files：
  - 数据库：`db/migrations/021_qr_codes.sql`（新增）。
  - 网页：`apps/web/src/lib/{auth.ts,cells.ts,label-sources.ts,label-templates.ts}`，新增 `apps/web/src/lib/{qr.ts,qr-login.ts,qr-place.ts,qr-print.ts,qr-svg.ts,qr-targets.ts,shrink-image.ts,qr-codes.test.ts}`，改 `freezer-box-routes.test.ts`；接口 `apps/web/src/app/api/v1/auth/{login,logout,password}/route.ts`、`admin/users/[id]/route.ts`、`cells/{route.ts,[id]/route.ts,export/route.ts}`、`freezer/{containers/route.ts,containers/[id]/scan/route.ts,samples/route.ts,samples/batch/route.ts,ocr/route.ts}`、`label-print/{print,preview,printers}/route.ts`，新增 `auth/devices/`、`auth/qr-login/`、`qr/`；页面 `apps/web/src/app/{login/page.tsx,f/b/[id]/BoxClient.tsx,f/b/[id]/page.tsx,globals.css}`、`(app)/{account/page.tsx,admin/users/page.tsx,cells/CellsClient.tsx,label-print/LabelPrintClient.tsx}`，新增 `apps/web/src/app/{q/,l/}`；`apps/web/package.json`、`package-lock.json`；新增 `apps/web/scripts/serve-qr-ui.mjs`。
  - 识别服务：`apps/ocr/ocr/{server.py,worker.py}`、`apps/ocr/tests/test_server.py`（新增 `/qr` 解码，依赖不变）。
  - 文档：见上。
- 部署：只需新 `app.zip`（网页新依赖已随 standalone 打包；标签服务与识别服务依赖未变，不用拷 `runtime\`）；安装时自动执行迁移 021。部署需另行确认。
- Rollback：未部署前 `git checkout --` 上述已修改文件并删除新增文件；已部署则重装上一版 `app.zip`。迁移 021 只新增表和可空列、放宽细胞架号/层非空，旧版不读这些内容；但若已有「待补录」细胞（架号为空），旧版细胞页显示位置为空，回滚前应先补录或删除这些记录。
