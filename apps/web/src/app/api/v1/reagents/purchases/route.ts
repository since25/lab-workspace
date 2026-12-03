import { requireScanUser } from "@/lib/auth";
import { handle, ok, str } from "@/lib/http";
import { getPurchaseById, matchPurchases } from "@/lib/reagents";

// 录入试剂时匹配部门采购记录（本人申请、近 90 天收货的排前面），或按 id 精确读取单条采购记录
export const GET = handle(async (req: Request) => {
  const user = await requireScanUser();
  const sp = new URL(req.url).searchParams;
  const id = Number(str(sp.get("id")));
  if (Number.isInteger(id) && id > 0) {
    return ok({ item: await getPurchaseById(id) });
  }
  const q = str(sp.get("q"));
  return ok({ items: q ? await matchPurchases(user, q) : [] });
});
