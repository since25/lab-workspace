import { audit } from "@/lib/audit";
import { requireScanUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { checkContainerPlace, insertContainer, parseContainerInput, parseSampleInput } from "@/lib/freezer-server";
import { HttpError, handle, ok, readJson, str } from "@/lib/http";
import { canBindBox, getCode, loadBox, loadSample, parseCellEntry } from "@/lib/qr-targets";
import { setPendingPlace } from "@/lib/qr-place";
import { insertItems, insertProduct, parseItem, parseProduct } from "@/lib/reagents";

// 空白码绑定（docs/lab-qr-codes.md 4.1–4.3）：
// - {kind: "freezer_box", target_id}：自己的盒子或公共盒
// - {kind: "freezer_box", box: {freezer_id, shelf_no, rack_no?, name}}：扫码新建盒子（本人的）并绑定
// - {kind: "freezer_sample", target_id}：自己的样品；绑定后记为「待放入」，接着扫盒子码即可放入
// - {kind: "cell_batch", target_id}：已有细胞批次
// - {kind: "cell_batch", cell: {...}}：扫码新建细胞批次（填了位置即在库，否则待补录）；冻存人默认本人
// - {kind: "reagent_item", product_id | product: {...}, received_at?, expires_on?, material_id?}：一瓶一码登记试剂；
//   时间不填取服务器当前时间；登记后记为待放入，接着扫盒子码即可放入
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/qr/[code]/bind">) => {
  const user = await requireScanUser();
  const body = await readJson(req);
  const kind = str(body.kind);
  const result = await withTransaction(async (c) => {
    const row = await getCode((await ctx.params).code, c, true);
    if (row.status !== "blank") throw new HttpError(409, "这张码已经绑定过了");
    let targetId = Number(body.target_id);
    if (kind === "freezer_box" && body.box && typeof body.box === "object") {
      const input = parseContainerInput({ ...(body.box as Record<string, unknown>), kind: "box" });
      await checkContainerPlace(c, user, input);
      targetId = await insertContainer(c, user.id, input);
      await audit(user.id, "freezer_container.create", "freezer_container", targetId, { ...input, via: "qr" }, req, c);
    } else if (kind === "freezer_box") {
      const box = Number.isInteger(targetId) ? await loadBox(targetId, c) : null;
      if (!box || !canBindBox(user, box)) throw new HttpError(404, "盒子不存在或不是你的");
    } else if (kind === "freezer_sample") {
      if (body.sample && typeof body.sample === "object") {
        const sIn = parseSampleInput(body.sample as Record<string, unknown>, false);
        const cid = Number((body.sample as Record<string, unknown>).container_id);
        let containerId: number | null = null;
        if (Number.isInteger(cid) && cid > 0) {
          const box = await loadBox(cid, c);
          if (!box || !canBindBox(user, box)) throw new HttpError(404, "盒子不存在或不是你的");
          containerId = cid;
        }
        const sr = await c.query<{ id: number }>(
          `INSERT INTO freezer_samples(owner_id, container_id, name, project_no, sample_type, remarks, status, stored_on)
           VALUES ($1,$2,$3,$4,$5,$6,$7,current_date) RETURNING id`,
          [user.id, containerId, sIn.name, sIn.project_no ?? "", sIn.sample_type ?? "", sIn.remarks ?? "", containerId ? "stored" : "removed"]
        );
        targetId = sr.rows[0].id;
        await audit(user.id, "freezer_sample.create", "freezer_sample", targetId, { name: sIn.name, container_id: containerId, via: "qr" }, req, c);
      } else {
        const r = Number.isInteger(targetId) ? await loadSample(targetId, c) : null;
        if (!r || r.sample.owner_id !== user.id) throw new HttpError(404, "样品不存在或不是你的");
      }
    } else if (kind === "cell_batch") {
      if (body.cell && typeof body.cell === "object") {
        const e = parseCellEntry(body.cell as Record<string, unknown>, false);
        const complete = e.rack_no !== null;
        const r = await c.query<{ id: number }>(
          `INSERT INTO cell_inventory(rack_no, layer_no, cell_name, source, passage, density, viability, freezing_medium,
             tube_count, tube_count_raw, depositor, frozen_on, frozen_on_raw, remarks, needs_review, entry_status, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,false,$15,$16) RETURNING id`,
          [e.rack_no, e.layer_no, e.cell_name, e.source, e.passage, e.density, e.viability, e.freezing_medium, e.tube_count,
            e.tube_count == null ? "" : String(e.tube_count), e.depositor || user.display_name, e.frozen_on, e.frozen_on ?? "",
            e.remarks, complete ? "complete" : "pending", user.id]
        );
        targetId = r.rows[0].id;
        await audit(user.id, "cell.create", "cell", targetId, { cell_name: e.cell_name, tube_count: e.tube_count, via: "qr" }, req, c);
      } else {
        const r = Number.isInteger(targetId) ? await c.query("SELECT id FROM cell_inventory WHERE id = $1", [targetId]) : { rowCount: 0 };
        if (!r.rowCount) throw new HttpError(404, "细胞记录不存在");
      }
    } else if (kind === "reagent_item") {
      let productId = Number(body.product_id);
      if (body.product && typeof body.product === "object") {
        productId = await insertProduct(c, parseProduct(body.product as Record<string, unknown>), user.id);
        await audit(user.id, "reagent.create", "reagent", productId, { via: "qr" }, req, c);
      } else if (!Number.isInteger(productId) || !(await c.query("SELECT 1 FROM reagent_products WHERE id = $1", [productId])).rowCount) {
        throw new HttpError(404, "品种不存在");
      }
      const item = parseItem(body);
      [targetId] = await insertItems(c, productId, { ...item, container_id: null }, 1, user.id);
      await audit(user.id, "reagent_item.create", "reagent", productId, { count: 1, item_ids: [targetId], via: "qr" }, req, c);
    } else {
      throw new HttpError(400, "不支持的绑定类型");
    }
    await c.query(
      "UPDATE qr_codes SET status = 'bound', target_kind = $2, target_id = $3, bound_by = $4, bound_at = now() WHERE code = $1",
      [row.code, kind, targetId, user.id]
    );
    const sampleNeedsPlace = kind === "freezer_sample" && !(body.sample && Number((body.sample as Record<string, unknown>).container_id) > 0);
    if (sampleNeedsPlace || kind === "reagent_item") await setPendingPlace(c, user.id, row.code);
    await audit(user.id, "qr.bind", "qr_code", row.code, { kind, target_id: targetId, via: "qr" }, req, c);
    return { kind, target_id: targetId };
  });
  return ok(result);
});
