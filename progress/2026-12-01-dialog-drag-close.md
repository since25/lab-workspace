# 2026-12-01 弹层内拖选文字误关闭

## What was done

- 现象：在弹层（如新建盒子）的输入框里按下鼠标拖选文字，滑到弹层外松手，弹层被关闭，已填内容丢失。
- 原因：遮罩的关闭判断挂在「点击」上。鼠标在输入框按下、在遮罩松开时，浏览器把这次点击算到遮罩上。
- 修复：7 处遮罩改为「鼠标按下时就在遮罩上才关闭」（`onClick` → `onMouseDown`），与表格页（`sheets/page.tsx`）已有写法一致。涉及冰箱（各弹层共用的 `Dialog`）、细胞冻存 2 处、物料库存 2 处、标签打印 1 处、操作指南 1 处。

## Testing

- 均在本机（macOS）运行。
- 界面检查（一次性脚本，脱敏示例数据，不连数据库，本机 Chrome 无界面模式）：冰箱页打开「新建盒子/框」，输入框内按下拖到弹层外松手 → 弹层仍在、已填内容保留；在遮罩空白处点一下 → 正常关闭。
- 对照：把冰箱页临时还原为旧写法，同一检查报「拖选后弹层不应关闭」失败；恢复后通过。
- `tsc --noEmit` 通过。
- 未验证：其余 4 个页面的 6 处弹层只做了同样的一行改动与类型检查，没有逐个在界面上操作；没有跑 vitest 全套（本次不涉及被测逻辑）；未部署到 windows-wg。

## Notes

- Changed files：
  - `apps/web/src/app/(app)/freezer/FreezerClient.tsx`
  - `apps/web/src/app/(app)/cells/CellsClient.tsx`
  - `apps/web/src/app/(app)/materials/stock/page.tsx`
  - `apps/web/src/app/(app)/label-print/LabelPrintClient.tsx`
  - `apps/web/src/app/(app)/guides/page.tsx`
- Rollback：把上述 7 处 `className="dialog-backdrop" onMouseDown=` 改回 `onClick=`，或回退本次提交。
