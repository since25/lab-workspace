"use client";

import type { ColumnType, SheetColumn, SheetVisibility } from "@/lib/sheets";

export interface DraftColumn {
  key?: string;
  name: string;
  type: ColumnType;
  optionsText: string;
}

export const VISIBILITY_LABEL: Record<SheetVisibility, string> = {
  private: "仅自己可见",
  shared_read: "全员只读",
  shared_edit: "全员可编辑",
};

export const COL_TYPE_LABEL: Record<ColumnType, string> = {
  text: "文本",
  number: "数字",
  date: "日期",
  select: "单选下拉",
  checkbox: "复选框",
};

export function toDraftColumns(cols: SheetColumn[]): DraftColumn[] {
  return cols.map((c) => ({
    key: c.key,
    name: c.name,
    type: c.type,
    optionsText: c.options?.join("，") ?? "",
  }));
}

export function fromDraftColumns(drafts: DraftColumn[]) {
  return drafts.map((d) => ({
    key: d.key,
    name: d.name.trim(),
    type: d.type,
    options: d.type === "select" ? d.optionsText.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean) : undefined,
  }));
}

export function ColumnEditor({
  columns,
  onChange,
}: {
  columns: DraftColumn[];
  onChange: (next: DraftColumn[]) => void;
}) {
  function update(idx: number, patch: Partial<DraftColumn>) {
    onChange(columns.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  }

  function move(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= columns.length) return;
    const copy = [...columns];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    onChange(copy);
  }

  function remove(idx: number) {
    if (columns.length <= 1) return;
    const target = columns[idx];
    if (target.key && !window.confirm(`确定移除列「${target.name}」？移除后该列将在表格中隐藏。`)) return;
    onChange(columns.filter((_, i) => i !== idx));
  }

  function add() {
    onChange([...columns, { name: `新列${columns.length + 1}`, type: "text", optionsText: "" }]);
  }

  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 8 }}>
        <span className="muted" style={{ fontSize: 13 }}>列定义（共 {columns.length} 列，支持调整顺序）</span>
        <span className="spacer" />
        <button type="button" onClick={add}>+ 添加列</button>
      </div>
      <div className="sheet-col-editor">
        {columns.map((col, idx) => (
          <div className="sheet-col-item" key={col.key ?? `new-${idx}`}>
            <input
              type="text"
              value={col.name}
              placeholder="列名"
              aria-label={`第 ${idx + 1} 列名称`}
              onChange={(e) => update(idx, { name: e.target.value })}
            />
            <select
              value={col.type}
              aria-label={`第 ${idx + 1} 列类型`}
              onChange={(e) => update(idx, { type: e.target.value as ColumnType })}
            >
              {(Object.keys(COL_TYPE_LABEL) as ColumnType[]).map((t) => (
                <option key={t} value={t}>{COL_TYPE_LABEL[t]}</option>
              ))}
            </select>
            {col.type === "select" ? (
              <input
                type="text"
                value={col.optionsText}
                placeholder="选项，逗号分隔（如 待处理, 进行中, 已完成）"
                aria-label={`第 ${idx + 1} 列选项`}
                onChange={(e) => update(idx, { optionsText: e.target.value })}
              />
            ) : (
              <span className="muted" style={{ fontSize: 12, paddingLeft: 4 }}>
                {col.type === "date" ? "YYYY-MM-DD" : col.type === "number" ? "数值" : col.type === "checkbox" ? "勾选框" : "自由文本"}
              </span>
            )}
            <div style={{ display: "flex", gap: 4 }}>
              <button type="button" title="上移" disabled={idx === 0} onClick={() => move(idx, -1)} style={{ padding: "4px 8px" }}>↑</button>
              <button type="button" title="下移" disabled={idx === columns.length - 1} onClick={() => move(idx, 1)} style={{ padding: "4px 8px" }}>↓</button>
              <button type="button" className="danger" title="删除列" disabled={columns.length <= 1} onClick={() => remove(idx)} style={{ padding: "4px 8px" }}>×</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
