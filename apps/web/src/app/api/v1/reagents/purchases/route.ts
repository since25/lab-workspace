import { requireScanUser } from "@/lib/auth";
import { handle, ok, str } from "@/lib/http";
import { matchPurchases } from "@/lib/reagents";

// 录入试剂时匹配部门采购记录（本人申请、近 90 天收货的排前面）
export const GET = handle(async (req: Request) => {
  const user = await requireScanUser();
  const q = str(new URL(req.url).searchParams.get("q"));
  return ok({ items: q ? await matchPurchases(user, q) : [] });
});
