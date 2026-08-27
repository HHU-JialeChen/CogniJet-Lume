"use client";

import { useMemo } from "react";
import type { FlowCanvasNode } from "./nodes";
import { NODE_META } from "./nodes";

const OPERATORS = [
  "==", "!=", ">", ">=", "<", "<=",
  "contains", "not_contains", "is_empty", "is_not_empty",
];

interface Props {
  node: FlowCanvasNode | null;
  availableFields: string[];
  onChangeLabel: (id: string, label: string) => void;
  onChangeConfig: (id: string, config: Record<string, unknown>) => void;
  onDelete: (id: string) => void;
}

const inputCls =
  "w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 outline-none focus:border-indigo-400 focus:ring-1 focus:ring-indigo-200";
const labelCls = "mb-1 block text-[10px] font-semibold text-slate-500";

export default function Inspector({
  node,
  availableFields,
  onChangeLabel,
  onChangeConfig,
  onDelete,
}: Props) {
  const set = (key: string, value: unknown) =>
    onChangeConfig(node!.id, { ...node!.data.config, [key]: value });

  const fields = useMemo(() => {
    const raw = node?.data.config.fields;
    return Array.isArray(raw)
      ? (raw as { name?: string; label?: string }[])
      : [];
  }, [node?.data.config.fields]);

  const outputText = useMemo(() => {
    if (!node) return "";
    const raw = node.data.config.output_fields ?? node.data.config.output_field ?? [];
    if (Array.isArray(raw)) return raw.join(", ");
    return String(raw ?? "");
  }, [node]);

  if (!node) {
    return (
      <aside className="w-72 shrink-0 border-l border-slate-200 bg-slate-50 p-4">
        <p className="text-xs text-slate-400">
          选中画布中的节点以配置属性
        </p>
      </aside>
    );
  }

  const meta = NODE_META[node.type];
  return (
    <aside className="w-72 shrink-0 overflow-y-auto border-l border-slate-200 bg-slate-50 p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className={`text-sm font-semibold ${meta.color}`}>
          {meta.label}节点
        </div>
        <button
          onClick={() => onDelete(node.id)}
          className="rounded-md px-2 py-1 text-[10px] text-red-500 hover:bg-red-50"
        >
          删除
        </button>
      </div>

      <div className="mb-3">
        <label className={labelCls}>节点名称</label>
        <input
          className={inputCls}
          value={node.data.label}
          onChange={(e) => onChangeLabel(node.id, e.target.value)}
        />
      </div>

      {node.type === "input" && (
        <div className="space-y-3">
          <div>
            <label className={labelCls}>输入字段</label>
            <div className="space-y-2">
              {fields.map((f, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <input
                    className={inputCls}
                    placeholder="字段名"
                    value={f.name ?? ""}
                    onChange={(e) => {
                      const next = [...fields];
                      next[i] = { ...f, name: e.target.value };
                      set("fields", next);
                    }}
                  />
                  <input
                    className={inputCls}
                    placeholder="显示名"
                    value={f.label ?? ""}
                    onChange={(e) => {
                      const next = [...fields];
                      next[i] = { ...f, label: e.target.value };
                      set("fields", next);
                    }}
                  />
                  <button
                    className="shrink-0 text-slate-400 hover:text-red-500"
                    onClick={() => set("fields", fields.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <button
              className="mt-2 rounded-md border border-dashed border-slate-300 px-2 py-1 text-[10px] text-slate-500 hover:border-indigo-300 hover:text-indigo-500"
              onClick={() => set("fields", [...fields, { name: "", label: "" }])}
            >
              + 添加字段
            </button>
            <p className="mt-2 text-[10px] leading-relaxed text-slate-400">
              字段名作为 State 键，供后续节点的 {"{字段名}"} 模板引用。
            </p>
          </div>
        </div>
      )}

      {node.type === "output" && (
        <div>
          <label className={labelCls}>输出字段（逗号分隔）</label>
          <input
            className={inputCls}
            value={outputText}
            placeholder="answer, summary"
            onChange={(e) => onChangeConfig(node.id, { output_fields: e.target.value })}
          />
          <p className="mt-2 text-[10px] leading-relaxed text-slate-400">
            从 State 中选择结果字段，运行完成后展示。
          </p>
        </div>
      )}

      {node.type === "llm" && (
        <div className="space-y-3">
          <div>
            <label className={labelCls}>模型（留空用默认）</label>
            <input
              className={inputCls}
              value={String(node.data.config.model ?? "")}
              placeholder="deepseek-chat"
              onChange={(e) => set("model", e.target.value)}
            />
          </div>
          <div>
            <label className={labelCls}>温度</label>
            <input
              type="number"
              step="0.1"
              min="0"
              max="2"
              className={inputCls}
              value={String(node.data.config.temperature ?? 0.3)}
              onChange={(e) => set("temperature", Number(e.target.value))}
            />
          </div>
          <div>
            <label className={labelCls}>系统提示词</label>
            <textarea
              rows={3}
              className={inputCls}
              value={String(node.data.config.system_prompt ?? "")}
              onChange={(e) => set("system_prompt", e.target.value)}
            />
          </div>
          <div>
            <label className={labelCls}>提示词模板（支持 {"{字段名}"} 引用）</label>
            <textarea
              rows={4}
              className={inputCls}
              value={String(node.data.config.prompt_template ?? "")}
              onChange={(e) => set("prompt_template", e.target.value)}
            />
          </div>
          <div>
            <label className={labelCls}>输出字段（写入 State）</label>
            <input
              className={inputCls}
              value={String(node.data.config.output_field ?? "")}
              placeholder="answer"
              onChange={(e) => set("output_field", e.target.value)}
            />
          </div>
        </div>
      )}

      {node.type === "condition" && (
        <div className="space-y-3">
          <div>
            <label className={labelCls}>判断字段</label>
            <select
              className={inputCls}
              value={String(node.data.config.field ?? "")}
              onChange={(e) => set("field", e.target.value)}
            >
              <option value="">选择字段…</option>
              {availableFields.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>运算符</label>
            <select
              className={inputCls}
              value={String(node.data.config.operator ?? "is_not_empty")}
              onChange={(e) => set("operator", e.target.value)}
            >
              {OPERATORS.map((op) => (
                <option key={op} value={op}>{op}</option>
              ))}
            </select>
          </div>
          {["is_empty", "is_not_empty"].includes(String(node.data.config.operator)) ? null : (
            <div>
              <label className={labelCls}>比较值</label>
              <input
                className={inputCls}
                value={String(node.data.config.value ?? "")}
                onChange={(e) => set("value", e.target.value)}
              />
            </div>
          )}
          <p className="text-[10px] leading-relaxed text-slate-400">
            从「真」/「假」输出端口连线到后续节点。
          </p>
        </div>
      )}
    </aside>
  );
}
