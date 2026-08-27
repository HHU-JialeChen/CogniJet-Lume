"use client";

import type { FlowNodeType } from "@/lib/api";
import { NODE_META } from "./nodes";

const PALETTE: { type: FlowNodeType; hint: string }[] = [
  { type: "input", hint: "定义输入字段" },
  { type: "llm", hint: "大模型生成/回答" },
  { type: "condition", hint: "if/else 条件路由" },
  { type: "output", hint: "选择输出字段" },
];

export default function NodePalette() {
  return (
    <aside className="w-52 shrink-0 border-r border-slate-200 bg-slate-50 p-3">
      <p className="mb-2 text-xs font-semibold text-slate-500">节点库</p>
      <div className="space-y-2">
        {PALETTE.map(({ type, hint }) => {
          const meta = NODE_META[type];
          return (
            <div
              key={type}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("application/reactflow", type);
                e.dataTransfer.effectAllowed = "move";
              }}
              className={`cursor-grab rounded-lg border ${meta.border} bg-white px-3 py-2 shadow-sm transition hover:shadow active:cursor-grabbing`}
            >
              <div className={`text-xs font-semibold ${meta.color}`}>{meta.label}</div>
              <div className="mt-0.5 text-[10px] leading-tight text-slate-400">{hint}</div>
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-[10px] leading-relaxed text-slate-400">
        拖拽节点到画布，连接端口构建工作流。条件节点含「真/假」两个输出端口。
      </p>
    </aside>
  );
}
