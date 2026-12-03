# V1 API 草案

所有接口前缀为 `/api/v1`，除登录接口外需要有效会话。

## 认证

- `POST /auth/login`：用户名/密码登录（连续失败 5 次锁定 15 分钟）；带 `remember_device: true` 时**只**发手机设备凭证（cookie `lab_device`，最后一次使用起 180 天有效，只能扫码与登记），不建完整会话；登录页只在从扫码页跳来时提供该选项。见 `lab-qr-codes.md` 7.1
- `POST /auth/logout`：注销；这台设备记住过手机的，一并注销其设备凭证
- `GET /auth/devices`、`DELETE /auth/devices/:id`：我的设备（需正常登录）；改密码、管理员重置密码或停用账号时全部设备凭证失效；管理员 `PATCH /admin/users/:id {revoke_devices: true}` 注销某人全部设备
- 电脑扫码登录（`lab-qr-codes.md` 7.2）：`POST /auth/qr-login`（未登录可调，返回 `{code, secret, url, expires_at}`，2 分钟有效）→ 手机 `GET /auth/qr-login/:code` 看电脑信息、`POST /auth/qr-login/:code {action: "approve"|"reject", password?}`（设备凭证超过 30 天没输密码时需 `password`，否则 `428`）→ 电脑 `POST /auth/qr-login/:code/claim {secret}` 领取会话（一次性，返回 `{status}`：`waiting`/`ok`/`rejected`/`expired`/`used`）
- **扫码范围**：设备凭证只能调用 `/qr/*`、`/auth/qr-login/:code`（手机端）、盒子页用到的 `GET /freezer/containers`、`GET /freezer/containers/:id/scan`、`POST /freezer/samples`、`POST /freezer/samples/batch`、`POST /freezer/ocr` 与 `GET /label-print/printers`；其余接口只认正常登录
- `GET /auth/me`：当前用户
- `PATCH /auth/password`：修改自己的密码
- `GET /health`：健康检查（无需登录，只返回数据库与分析服务是否可用）

## Guide

- `GET /guides`
- `POST /guides`
- `PATCH /guides/:id`
- `DELETE /guides/:id`
- `GET /guides/export`：导出 CSV；`?template=1` 只下载表头作为导入模板
- `POST /guides/import`：表单字段 `file`（.csv/.xlsx，列同导出模板）、`mode=preview|commit`；同名覆盖、新名新增

## 分析任务

上传的文件只存在于分析服务的临时工作区，数据库 `analysis_jobs` 只记录任务归属与状态；每个接口都校验任务属于当前用户。

- `POST /analysis/sanger/upload?filename=&job=`：请求体为单个 `.ab1`（或含 `.ab1` 的 `.zip`）二进制；不带 `job` 时新建任务，返回 `{job, files}`
- `POST /analysis/sanger/analyze`：`{job, sequence, target_position, target_base, edited_base, bystander_position?, files?, ref_sequence?, rename_config?}`；进入全站队列，立即返回 `202` 与排队状态。`bystander_position` 须在 guide 内、不等于目标位且与目标碱基同一种碱基；填写时网页把它展开到 `files`（已上传的服务器文件名）每一个上，作为分析服务的逐文件 `guide_overrides` 送出，结果多「Bystander_Position」「Bystander_Position_Edit_Rate」两列
- `POST /analysis/nanopore/upload?filename=`：请求体为厂商交付包 `.zip`，只解出 Sequences / fastq / Bam(`*.bam`) / Frequency_tables / Suspious_sites，返回 `{job, samples}`；分析结果 summary 末尾多 `Indel_Read_Source`（fastq / BAM）、`Indel_Reads`、`Indel_Deletion_Read_Rate`、`Indel_Insertion_Read_Rate`（%）、`Indel_Caveat`（读段来自 BAM 时提示大缺失可能偏低）五列，结果 `indel_rows` 为逐读段 indel 长表，结果包多 `indel` 工作表（2026-11-18 起，方法版本 4；此前的 `Data_Source` / `Data_Note` 两列已去掉）。2026-11-24 起（方法版本 9）summary 另有 `Read_Copies`、`Concatemer_Read_Rate`、`Detected_Copies`、`Max_Total_Edit_Rate`、`Top_Total_Edit_Position`；检测可带 `window_mode: "scan"`（不带目标位，测窗口内每一位的总编辑率），网页暂未提供该入口
- `POST /analysis/nanopore/analyze`：`{job, rows:[{file, guide, target_position, target_base, edited_base, bystander_position?}]}`；同样入队返回 `202`。网页队列执行时向分析服务 `POST /api/nanopore/analyze` 提交后台任务（R 回 `202`，忙时 `503 busy` 则等待重提），再每 2 秒轮询 `GET /api/nanopore/analyze?session_id=` 直到 `done` / `error`（最长 1 小时）
- `GET /analysis/jobs/:id`：排队/运行状态 `{status: queued|running|done|failed|lost, position, wait_seconds, elapsed_seconds, estimate_seconds, remaining_seconds, queue_length, result?, error?}`
  - 完成时 `result.celebrate = {n, mine}`：本次成功样品数、本人累计同类（Sanger/纳米孔）样品数，页面据此显示「恭喜完成」提示
- `GET /analysis/jobs/:id/download`：结果 ZIP（Excel 汇总；Sanger 另含重命名后的 `.ab1`）
- `DELETE /analysis/jobs/:id`：立即清理临时任务

任务过期或已清理后返回 `410 Gone`；排队或运行中的任务不能追加文件、下载（`409`），运行中的任务不能清理（`409`），排队中的任务清理时移出队列。

排队策略：分析服务是单进程，网页服务维护一个全站先进先出队列（Sanger 与纳米孔共用），同一时间只运行一个任务。预计时长 = 固定开销 + 每文件（样本）平均耗时 × 数量，平均耗时按每个完成任务的实际耗时滑动更新。队列在网页服务内存中，服务重启后排队中的任务状态为 `lost`，需重新提交。

## 资源库

- `GET /cells`：`rack`、`layer`、`q`（名称/来源/存放人/备注模糊）、`source`、`depositor`、`medium`（冻存液；三者精确匹配）、`review=1`；同时返回 `options`（细胞名称、来源、冻存液、存放人的已有值，供下拉候选）
- `GET /cells/export`：同列表的筛选参数，另可带 `ids=1,2,3` 只导出勾选的记录；返回 `.xlsx`
- `POST /cells`
- `PATCH /cells/:id`（含修改管数；写入修改历史）
- `DELETE /cells/:id`（仅 admin）
- `GET /cells/:id/history`
- `POST /cells/import`：表单字段 `file`、`mode=preview|commit`；追加导入，跳过与现有记录完全相同的行
- `GET /materials`：`q`、`brand`、`requester`、`category`、`status`、`receipt`（后五项精确匹配）、`used_up=1`（仅已用完；默认未用完）、`sort`、`dir`、`page`；列表、总数与 `facets` 均受展示部门及使用状态限制，另返回 `departments`、`pending_count`
- `POST /materials/import`（仅 admin；`mode=preview|commit`；按采购单编码＋物料编码增量更新，保留本地标记；返回 `inserted/updated/unchanged`，不删除旧记录）
- `POST /materials/:id/usage`：`{action:"mark",confirmed:true}`；普通成员提交待审批申请，管理员直接标记；`restore/approve/reject` 仅 admin，超出展示部门的记录不可操作
- `GET /admin/materials/usage-requests?page=`：仅 admin，分页查询展示部门的未批准申请
- `POST /admin/materials/usage-requests`：仅 admin，`{ids,action:"approve"|"reject"}`，单次最多 500 条；已变化的状态跳过，任一 ID 不存在或超出范围则整批拒绝
- `GET /materials/stock`：常用耗材库存列表，所有登录用户；`category`（大类，如 `塑料耗材`，按「大类/」前缀过滤；或配置中的完整类别「大类/子类」）、`q`（名称/品牌/规格/备注）、`status=out|stale|ok`；返回 `groups`（大类标签卡汇总，含空大类）、`categories`（每个子类汇总）、`items`、`summary`、`stale_days`、`review`（`{pending,inbound}` 核对工作台待办数）。汇总字段为 `item_count/out_count/stale_count/last_checked_at`。状态三态：`out` 需采购（已核对且数量为 0），`stale` 从未核对或超过 `stale_days` 天未核对，`ok` 其余；不再返回 `safety_stock`。每个 item（= 一个槽位）附带 `slot_key`、`baseline_at`、`skus`（已挂货号 `[{item_name,brand,spec_model}]`）、`monthly_usage` 与 `usage_basis`（`checks` 按盘点差 / `purchases` 按采购估算 / null）、`last_purchase`（`{on,quantity,unit}` 或 null，取已归入该槽位的采购）、`pending_inbound`（基线后待入库条数）
- `POST /materials/stock`：仅 admin，新增条目 `{category,item_name,brand?,spec_model?,unit?,quantity?,note?}`；`quantity` 省略表示未核对（状态 `stale`）；`safety_stock` 已停用，传入会被忽略；同名同品牌同规格重复返回 409
- `PATCH /materials/stock/:id`：仅 admin，修改类别/名称/品牌/规格/单位/备注；传 `quantity` 返回 400（数量须走核对）；`safety_stock` 已停用，传入会被忽略
- `DELETE /materials/stock/:id`：仅 admin，删除条目及核对历史，审计写快照
- `POST /materials/stock/:id/check`：仅 admin，`{quantity,note?,expected_revision?}`；`revision` 不一致返回 409，成功写入核对历史（`kind=check`）并递增版本；第一次核对写 `baseline_at`
- `GET /materials/stock/:id/checks?limit=10`：所有登录用户，最近盘点与入库历史（最多 50 条），每条带 `kind`（`check`/`inbound`）
- `POST /materials/stock/templates`：仅 admin，按内置模板补建缺失槽位；返回 `{templates,created,skipped}`
- `POST /materials/stock/sync`：仅 admin，匹配展示部门中尚未归入的启用采购记录：已知货号直接归入/排除，其余按规则给建议；返回 `{scanned,suggested,known,excluded,unmatched}`，不改库存数量；没有模板槽位时 400
- `GET /materials/stock/links?view=pending|inbound|done`：仅 admin，核对工作台列表；返回 `{view,items,counts:{pending,inbound},slots}`
- `POST /materials/stock/links/:materialId`：仅 admin，`{action:"confirm",stock_id?}` 确认/改归（同货号待确认记录一并处理，返回 `updated`）、`{action:"exclude"}` 排除、`{action:"stock",quantity?}` 基线后入库加数（默认采购数量）、`{action:"skip"}` 不加数；已入库记录不能改归属，非基线后记录不能入库
- `GET /materials/reconcile/search?q=&months=2`：所有登录用户；按名称/品牌/规格（同时比较去空格文本）返回匹配的库存条目、最多 500 条采购记录、近 N 月 `recent/unreceived/partial` 标记、`suggested_material_ids`、`pending_material_ids`、`departments` 和 `summary.truncated`。只读，供 agent 核对
- `POST /materials/reconcile`：所有登录用户，`{stock_id?,proposed_quantity?,material_ids?,note,confirmed:true}`；创建待审批请求，不立即改库存或采购标记。`stock_id` 与 `material_ids` 至少一个；库存已有待审批请求时 `409`
- `GET /materials/reconcile?status=all|pending|approved|rejected&page=`：成员只看自己，admin 看全部；返回 `materials` 明细、`stock_changed`（提交后库存 revision 变化）
- `GET /materials/reconcile/:id`：本人或 admin；其他账号按 `404`
- `GET /admin/materials/reconcile?status=pending&page=`：仅 admin，审批队列
- `POST /admin/materials/reconcile`：仅 admin，`{ids,action:"approve"|"reject",note?}`；批准时事务内更新库存、写核对历史、标记采购记录为已用完并清理待审批申请；提交后库存 revision 变化或采购记录不存在时整批 `409`，需驳回重提
- `GET /assets`：固定资产查询，默认返回汇总视图。
  - `view=group`（默认）：按「资产名称＋规格型号＋使用部门」汇总，每行带 `item_count`、`total_quantity`、`location_count` 与 `locations:[{location,item_count,total_quantity}]` 地点分布；100 组一页。
  - `view=item`：逐条明细，50 条一页。
  - `view=detail`：配合 `name`＋`spec`＋`group_department` 展开某个分组的明细（上限 500 条），沿用当前筛选。
  - 筛选：`q`（同时匹配名称、规格型号与两套资产编号）、`user`（模糊）、`category`、`location`、`department`（后三项精确），`sort`、`dir`、`page`；三种视图共用同一套筛选，保证汇总的地点条数与展开明细一致。
  - 展示范围：`ASSET_DISPLAY_DEPARTMENTS_JSON`（`lab.env`）配置的部门数组，未配置时默认只展示研发部，配置 `["*"]` 表示不限部门；范围外的数据即使用 `department` 参数指定也不会返回。响应含 `departments`（当前范围，空数组表示不限）、`facets.department`（范围内的部门候选）与 `total_rows`（台账全量条数）。
- `POST /assets/import`（仅 admin；`mode=preview|commit`；整表替换，台账全量入库，预览返回按部门条数与跳过行原因）
- `GET /imports/:id/errors`：未导入行清单 CSV

## 冰箱管理

普通用户只能访问自己的容器和样品；管理员或有「冰箱总览」权限的成员在查询接口带 `scope=all`（可加 `owner=<用户 id>`）只读查看全部人员，修改接口对他们同样只作用于自己的数据。

- `GET /freezer/freezers`：冰箱清单（停用的仅管理员可见）；设备凭证也可读（扫码页新建盒子选冰箱）
- `POST /freezer/freezers`、`PATCH /freezer/freezers/:id`、`DELETE /freezer/freezers/:id`：仅 admin；可带布局 `shelf_count`、`racks_per_shelf`（同时填或都不填）；有容器或架子的冰箱不能删除、布局缩小会切掉架子/容器时 `409`
- `GET /freezer/racks?freezer=`：该冰箱的架子（位置、分配人、规格、已用盒位数 `used`，不含内容），所有登录用户可看
- `POST /freezer/racks`：`{freezer_id, shelf_no, position, owner_id?, tiers?, depth?, remarks?}`；`PATCH /freezer/racks/:id`：`{owner_id, tiers, depth, remarks}`；`DELETE /freezer/racks/:id`：均仅 admin
- `GET /freezer/containers`：`scope`、`owner`、`freezer`；自己的视图含公共容器；返回位置与在库样品数
- `POST /freezer/containers`：`{freezer_id, kind: box|basket, name, shelf_no, rack_no?, slot_no?, tier_no?, depth_no?, is_shared?（仅 admin）, remarks?}`；放进别人或未分配的架子 `403`，格位已有盒子 `409`；无布局冰箱同位置已有盒子时返回 `warning`
- `PATCH /freezer/containers/:id`、`DELETE /freezer/containers/:id`（容器内有在库样品时 `409`）
- `GET /freezer/samples`：`scope`、`owner`、`freezer`、`status=stored|removed|all`（默认 stored）、`container`、`q`；同时返回各冰箱数量 `counts`（键为冰箱 id，另有 `all`）；`container` 为公共容器时返回其中所有人的样品
- `POST /freezer/samples`：批量存入 `{container_id | new_container, stored_on?, samples:[{name, project_no, sample_type, remarks}]}`，最多 500 管
- `PATCH /freezer/samples/:id`：修改样品信息；`DELETE /freezer/samples/:id`：删除录错记录
- `GET /freezer/samples/:id/history`：流转历史（本人、admin、有「冰箱总览」权限者；样品在公共容器里时所有人）
- `GET /freezer/owners`：全部人员视图的存放人筛选项（admin 或有「冰箱总览」权限者）
- `POST /freezer/samples/batch`：`{ids, action: remove|move, note?, container_id? | new_container?}`
- `POST /freezer/samples`、`POST /freezer/samples/batch` 可另带 `via: "qr"`（从盒子二维码页操作）与 `input: "text" | "ocr"`（快速录入的来源），只写入操作记录，便于统计使用量
- `GET /freezer/containers/:id/scan`：盒子二维码页数据。`access` 为 `owner`（自己的盒子）、`shared`（公共盒）、`view`（管理员或「冰箱总览」只读看别人的）、`limited`（普通成员看别人的，只返回盒子名、位置、主人，`samples` 为 `null`）；另返回 `can_store`、`can_print`、`ocr`（拍照识别是否启用）与在库样品（含 `mine`）。盒子不存在 `404`「这个盒子已不在系统里」
- `GET /freezer/containers/:id/scan` 另返回 `pending_place`：本人 10 分钟内激活过的样品（`{name}`），扫到能存入的其他盒子时提示「放进这个盒子？」
- `POST /freezer/ocr`：拍照识别，`multipart/form-data` 字段 `image`（jpg/png，≤10 MB）；转给本机识别服务后按「行列还原」整理成快速录入文本行 `{lines: string[]}`。未启用 `503`、格式不对 `415`、排队过多 `429`

## 统一二维码（`lab-qr-codes.md`）

码内容为 `<LAB_PUBLIC_URL>/q/<短码>`（7 位，不含 0 O 1 I L）。以下接口均接受正常登录或设备凭证，另注明的除外。

- `GET /qr/:code`：扫码页数据。`status` 为 `blank` / `bound` / `void`；已绑定时按 `kind` 返回：`freezer_box` → `box_id`；`freezer_sample` → `sample`（无权看时 `limited: true`，只给主人姓名）与 `mine`；`cell_batch` → `cell`（含 `viability`、`entry_status`）与 `takes`（取用记录）。另有 `can_print`、`can_void`。不是本系统的码 `404`
- `POST /qr/:code/bind`：空白码绑定，`{kind: "freezer_box"|"freezer_sample"|"cell_batch", target_id}`，或 `{kind: "cell_batch", cell: {...}}` 新建细胞批次（未填架号/层为待补录，冻存人默认本人），或 `{kind: "freezer_box", box: {freezer_id, shelf_no, rack_no?, name}}` 新建本人的盒子并绑定（设备凭证可用）。绑定样品后自动记为待放入。已绑定 `409`
- `POST /qr/:code/void`：作废（绑定人或管理员）
- `POST /qr/:code/cell`：补录 / 修改细胞批次，必须有架号与层，保存后为在库
- `POST /qr/:code/take {count}`：取出细胞 N 支，写 `cell.take` 操作记录（取用人、支数）；待补录或超出剩余 `409`
- `POST /qr/:code/carry`：把自己的样品记为待放入（10 分钟）；`POST /qr/place {container_id}` 放入；`DELETE /qr/place` 忽略
- `POST /qr/decode`：拍盒子码，`multipart/form-data` 字段 `image`（网页先缩到长边约 3200 像素），经本机识别服务解出二维码（zxing 优先、OpenCV 兜底），返回 `{container_id}`；认不出 `422`
- `GET /qr/search?kind=freezer_sample|cell_batch&q=`：「关联已有记录」搜索（样品只搜自己的在库样品）
- `POST /qr/:code/print {printer_id, copies}`：重打本码标签（同一张码，文字取最新数据），受「标签打印」开关约束
- `POST /qr/blank {count ≤100, preset_name?, printer_id}`：印空白码（需正常登录与标签打印权限）
- `POST /qr/cell-labels {cell_name, passage?, frozen_on?, copies ≤50, printer_id}`：新建冻存标签，建待补录细胞批次 + 一张码，同码打印 N 份（需正常登录与标签打印权限）
- `GET /cells` 支持 `pending=1` 只看待补录，`stats.pending` 为待补录条数；细胞字段新增 `viability`（活率 %，0–100）

## 试剂档案（`lab-qr-codes.md` 第 5 节，迁移 022）

标注「扫码范围」的接口也接受手机设备凭证，其余只认正常登录。

- `GET /reagents?q=`（扫码范围）：品种列表，搜名称、品牌、货号、规格及组分编号 / 名称；每行带 `in_stock`（未用完的实物数）、`attachments`、`component_codes`
- `POST /reagents`：新建品种 `{name, kind: commercial|homemade|other, brand?, catalog_no?, spec?, storage?, remarks?, components?: [{code, name, storage}]}`；有货号时「品牌 + 货号」唯一，没货号时「名称 + 品牌 + 规格」唯一，重复 `409`
- `GET /reagents/:id`（扫码范围）：品种、组分、附件、实物与 `can_manage`；`PATCH` 修改（组分带 `id` 的原样保留，组分管码继续有效）；`DELETE` 创建人或管理员，仍有实物时 `409`
- `POST /reagents/:id/items`：入库 / 配制 `{count ≤50, received_at?, expires_on?, opened_on?, location?, container_id?, material_id?, printer_id?}`，每盒一条实物一张码，`received_at` 不填取服务器当前时间；带 `printer_id` 时同时打印（模拟打印机返回 `images`）
- `PATCH /reagents/items/:id`（扫码范围）：`{status: unopened|in_use|used_up, expires_on?, opened_on?, location?}`，标记在用且没有开封日期时记为今天；`DELETE` 入库人或管理员
- `POST /reagents/items/:id/print {printer_id, copies?, item?, component_ids?}`：打印实物码与组分管码（码已有就用原来那张）
- `POST /reagents/:id/attachments`：`multipart/form-data` 字段 `file`，PDF / doc / docx / xls / xlsx / png / jpg，≤20 MB，扩展名须与文件头一致；`GET /reagents/attachments/:id`（扫码范围）下载，PDF 与图片 `inline`、Office 文件 `attachment`；`DELETE` 上传人或管理员，只做标记
- `GET /reagents/purchases?q=`（扫码范围）：部门采购记录匹配，本人申请、近 90 天收货的在前
- `POST /qr/:code/bind` 新增 `{kind: "reagent_item", product_id | product: {...}, material_id?, received_at?, expires_on?}`：一瓶一码登记，登记后记为待放入；`GET /qr/:code` 对试剂返回 `item`、`product`、`components`、`attachments` 与 `component_id`（组分管码）；`POST /qr/:code/carry` 与 `POST /qr/place` 同样适用于试剂

## 留言板

- `GET /feedback?status=open|closed|all`：成员只返回自己的，admin 返回全部；每条带 `unread`
- `POST /feedback`：`{title, body}`
- `GET /feedback/:id`：详情与全部回复，同时标记已读；看不到的按 `404`
- `POST /feedback/:id/posts`：`{body}`，发起人或 admin
- `PATCH /feedback/:id`：`{status: open|closed}`，仅 admin
- `GET /feedback/unread`：`{count}`，导航栏角标

## 管理

- `GET /admin/users`
- `POST /admin/users`
- `PATCH /admin/users/:id`：启用/停用、角色、`freezer_view_all`（冰箱总览）、`label_print_enabled`（标签打印可见性）、显示名、重置密码（停用或重置后该用户现有登录失效）
- `GET /admin/audit-logs`
- `GET /label-print/items`：按 `source` 分页返回可打印记录、字段与表格列白名单。`source` 取 `materials`（部门物料）、`freezer`（冰箱在库样品）、`freezer_box`（冰箱盒子，打二维码标签）、`assets`（固定资产）；参数 `q`、`page`、`page_size`（默认 20，最多 100），返回 `total`、`page`、`page_size`；未开通标签打印的账号返回 403。部门物料与固定资产的展示部门沿用各自页面的配置；冰箱样品普通成员只能取自己的，管理员或有「冰箱总览」权限的账号可取全部。
- `GET /label-print/printers`：返回启用的全局打印机及通过本机标签服务查询到的状态。
- `GET /label-print/media`：代理标签服务的 `/api/media`，返回纸张与单格尺寸（毫米、dpi、列数），页面用于模板规格标注和等比预览外框。
- `POST /label-print/preview`：`{source, ids, fields, template}`，生成预览位图；不打印。`template` 取 `name-detail`（名称大字 + 字段逐行，默认）、`uniform`（全字段等宽）、`name-only`（仅名称、超大字号）。工作台代理到标签服务时带 `layout:"two-up"` 与同一个 `template`：按选择顺序两两排入 30×15 mm 双列标签纸，奇数最后一条落左列、右列留空。
- `GET /label-print/templates?source=`：列出该来源未删除的自定义模板（TASK-90），开通标签打印的账号都可读。
- 预览/打印传 `template_id`（自定义模板编号）代替 `template` 时，字段、顺序与前缀以模板为准，忽略请求里的 `fields`；工作台转给标签服务时 `template` 取模板的 `base_template`，并附带 `style:{name_pt, detail_pt, line_gap}`。预览另接受 `draft`（未保存的模板参数，结构同下方管理接口），仅管理员可用，供编辑页预览。
- `GET|POST /admin/label-templates`、`PATCH|DELETE /admin/label-templates/:id`：管理员维护自定义模板，请求体 `{source, name, base_template, name_pt, detail_pt, line_gap, fields:[{key, prefix}]}`；来源创建后不能改；删除为隐藏。
- `POST /label-print/print`：`{request_id, source, ids, fields, template, printer_id, copies}`，`copies` 取 1–20（默认 1）；服务端校验账号开关、来源范围、字段白名单和启用设备后代理到 `LABELPRINT_URL`，并附带 `layout:"two-up"` 与 `template`；同一 `request_id` 只能提交一次。标签服务未带布局参数时保留旧的单幅标签兼容行为。
- `GET/POST /admin/printers`、`PATCH /admin/printers/:id`：仅管理员管理全局打印机目录。
