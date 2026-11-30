# 2026-11-30 冰箱盒子二维码：扫码存取、快速录入、本机拍照识别

## What was done

- 设计稿 [`docs/freezer-box-qr.md`](../docs/freezer-box-qr.md)（经用户确认：盒子级二维码、单位内网地址、扫自己的盒子能登记/扫别人的只显示主人、拍照对象为打印的表格和标签、接受新增 `segno` 与本机识别服务）。
- 盒子二维码页 `/f/b/<盒子编号>`（手机优先，不带顶栏）：
  - 权限接口 `GET /api/v1/freezer/containers/:id/scan`，按 owner / shared / view / limited 返回可见内容；普通成员扫别人的盒子只给盒子名、位置、主人，不查样品。
  - 点行勾选 → 取出（两次确认）/ 转移（选目标盒）；复用现有批量取出、转移、存入接口，操作记录加 `via: "qr"`、`input: "text" | "ocr"`。
  - 登录页支持 `next` 跳回（只接受站内相对路径）；各页面会话过期跳登录时也带当前页。
- 快速录入：一行一种样品，Tab / 中文逗号 / 两个以上空格分字段（不认英文逗号，与冰箱页批量存入一致），行末 `×N`；实时预览、错误行标红不能存入；语音用手机输入法自带话筒键。
- 拍照识别：
  - 新服务 `apps/ocr`（Python 标准库 HTTP + RapidOCR 3.10，自带 PP-OCR 模型离线可用），仅 127.0.0.1:8002；每张照片起子进程识别、用完退出，同一时间只识别一张；照片只在内存/标准输入中流转，不落盘。
  - 网页接口 `POST /api/v1/freezer/ocr`（≤10 MB、jpg/png、最多同时挂 5 张）；`lib/ocr-lines.ts` 做行列还原：相邻块接龙分行（容忍照片略歪）、认表头按列名重排、丢掉序号等无关列、数量列转 `×N`。
- 二维码标签：标签服务新增 `qr-name` 模板（`segno` 生成点阵，左侧 145 点二维码 + 右侧盒名与短写位置）；网页标签来源新增「冰箱盒子」（只能打自己的盒子，管理员可打公共盒），二维码网址取 `LAB_PUBLIC_URL`，未配置时拒绝打印；二维码模板与盒子来源互相绑定，不开放自定义模板（不改数据库约束）；盒子页「打印标签」直达并预选该盒。
- 安装：`build-bundle.sh` 打包 `apps/ocr` 与 `ocr-packages-*.zip`；`install.ps1` 另解压一份嵌入版 Python 到 `python-ocr`（依赖与标签服务分开）、注册 `LabWorkspace-OCR`、健康检查纳入识别服务、`lab.env` 缺项时补 `LAB_PUBLIC_URL`（自动取 10.129.* 地址）与 `OCR_ENABLED=true`；新增 `run-ocr.ps1`；`uninstall.ps1` 同步。
- 文档：`docs/freezer-box-qr.md`（新增）、`docs/api-contract.md`、`docs/architecture.md`、`docs/deployment.md`、`docs/label-print.md`、`README.md`。
- 脱敏预览脚本 `apps/web/scripts/serve-box-qr-ui.mjs`（不连数据库与识别服务）。

## Testing

- 测试均在本机（macOS）运行（用户同意本项目本机跑测试）。
- 网页：vitest 21 个文件 181 条全部通过（新增 `freezer-quick`、`ocr-lines`、`freezer-box-routes` 共 32 条；`label-print.test.ts` 来源清单按新增来源更新）；`tsc --noEmit` 通过；eslint 0 错误（3 条既有 `<img>` 警告）；`next build` 成功，路由含 `/f/b/[id]`、`/api/v1/freezer/containers/[id]/scan`、`/api/v1/freezer/ocr`。
- 标签服务：151 条全部通过（新增二维码逐模块与 segno 点阵比对、缺二维码内容报错；对齐用例给样例行补 `qr`）。渲染样张：Brady 30×15 与 POSTEK 30×20 两种版式都能排下。
- 识别服务：8 条全部通过，含用真实模型离线识别合成打印体图片。另用脱敏合成表（4 行 5 列、倾斜 2°）实测：20 个格子全部认对，单张约 1 秒，子进程内存峰值约 0.58 GB；该结果存为网页行列还原测试样本。
- 识别依赖按 win_amd64 / cp313 试装：全部有二进制包，补上 Windows 专用的 `colorama` 后依赖无遗漏；装开约 303 MB。
- 界面：脱敏预览在 375×812 手机尺寸下走通取出（两次确认）、转移、文字快速录入（错误行标红）、拍照识别回填并存入 8 管，以及公共盒、别人的盒子三种权限视图；据此缩短了两处会换行的按钮文字、去掉别人盒子页重复的主人标签。
- 未验证：windows-wg 上的安装、识别库加载（是否缺 VC++ 运行库）与内存；真实打印出的二维码用手机扫码距离；真实数据库下的端到端；真实样品表照片的分行分列效果。

## Notes

- Changed files：
  - 网页：`apps/web/src/app/f/b/[id]/{page.tsx,BoxClient.tsx}`、`apps/web/src/app/api/v1/freezer/containers/[id]/scan/route.ts`、`apps/web/src/app/api/v1/freezer/ocr/route.ts`、`apps/web/src/app/api/v1/freezer/samples/{route.ts,batch/route.ts}`、`apps/web/src/app/login/page.tsx`、`apps/web/src/app/(app)/label-print/LabelPrintClient.tsx`、`apps/web/src/app/globals.css`、`apps/web/src/lib/{client.ts,freezer-server.ts,label-sources.ts,label-styles.ts,label-templates.ts}`、新增 `apps/web/src/lib/{freezer-box.ts,freezer-quick.ts,next-path.ts,ocr-lines.ts}` 及测试 `freezer-box-routes.test.ts`、`freezer-quick.test.ts`、`ocr-lines.test.ts`、样本 `__fixtures__/ocr-table-blocks.json`，改 `label-print.test.ts`，新增 `apps/web/scripts/serve-box-qr-ui.mjs`。
  - 标签服务：`apps/labelprint/labelprint/{app.py,model.py,render.py}`、`apps/labelprint/requirements{,-win}.txt`、`apps/labelprint/tests/test_render.py`。
  - 识别服务（新增）：`apps/ocr/`。
  - 安装：`infra/windows/{build-bundle.sh,install.ps1,uninstall.ps1}`、新增 `infra/windows/run-ocr.ps1`。
  - 文档：`docs/freezer-box-qr.md`（新增）、`docs/{api-contract,architecture,deployment,label-print}.md`、`README.md`。
- 无数据库结构变化。部署需要连 `runtime\` 一起拷（标签服务依赖清单变了、识别服务依赖是新包）。
- 未提交、未部署。
- Rollback：`git checkout --` 上述已修改文件，删除新增文件与 `apps/ocr/`；已部署的话在 windows-wg 重装上一版 `app.zip` 并删除计划任务 `LabWorkspace-OCR`，`lab.env` 里多出的 `LAB_PUBLIC_URL`、`OCR_ENABLED` 不影响旧版。
