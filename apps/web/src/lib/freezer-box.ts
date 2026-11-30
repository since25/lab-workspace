import { canViewAllFreezer, type SessionUser } from "./auth";

// 扫盒子二维码后的访问级别（见 docs/freezer-box-qr.md 第 4 节）：
// - owner：自己的盒子，可看全部、可存入/取出/转移
// - shared：公共盒，所有人可看全部、可存入，只能取出/转移自己存的
// - view：管理员或开了「冰箱总览」的成员看别人的盒子，只读
// - limited：普通成员看别人的盒子，只显示盒子名、位置、主人，不显示样品
export type BoxAccess = "owner" | "shared" | "view" | "limited";

export function boxAccess(user: SessionUser, box: { owner_id: number; is_shared: boolean }): BoxAccess {
  if (box.owner_id === user.id) return "owner";
  if (box.is_shared) return "shared";
  return canViewAllFreezer(user) ? "view" : "limited";
}

export const canStoreInto = (a: BoxAccess) => a === "owner" || a === "shared";
export const canSeeSamples = (a: BoxAccess) => a !== "limited";
