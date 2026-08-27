"use client";

import { memo } from "react";
import {
  Handle,
  Position,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import type { FlowNodeDef, FlowNodeType } from "@/lib/api";

export interface FlowNodeData {
  label: string;
  config: Record<string, unknown>;
  summary?: string;
  running?: "idle" | "active" | "done" | "error";
  [key: string]: unknown;
}

export type FlowCanvasNode = Node<FlowNodeData, FlowNodeType>;

export const NODE_META: Record<
  FlowNodeType,
  { label: string; color: string; border: string }
> = {
  input: { label: "输入", color: "text-emerald-600", border: "border-emerald-300" },
  output: { label: "输出", color: "text-sky-600", border: "border-sky-300" },
  llm: { label: "LLM", color: "text-violet-600", border: "border-violet-300" },
  condition: { label: "条件", color: "text-amber-600", border: "border-amber-300" },
};

const RUN_STYLE: Record<string, string> = {
  active: "ring-2 ring-indigo-400 shadow-lg",
  done: "ring-2 ring-emerald-300",
  error: "ring-2 ring-red-400",
};

/** 节点配置摘要（画布上展示） */
export function nodeSummary(
  type: FlowNodeType,
  config: Record<string, unknown>,
): string {
  if (type === "input") {
    const fields = Array.isArray(config.fields)
      ? config.fields.map((f) => (f && typeof f === "object" ? (f as { name?: string }).name ?? "" : "")).filter(Boolean)
      : [];
    return fields.length ? `字段：${fields.join("、")}` : "定义输入字段";
  }
  if (type === "output") {
    const raw = config.output_fields ?? config.output_field ?? [];
    const list = Array.isArray(raw) ? raw : String(raw).split(",").map((s) => s.trim()).filter(Boolean);
    return list.length ? `输出：${list.join("、")}` : "选择输出字段";
  }
  if (type === "llm") {
    return String(config.output_field || "") ? `→ ${String(config.output_field)}` : "未设置输出字段";
  }
  if (type === "condition") {
    return `${String(config.field || "?")} ${String(config.operator || "is_not_empty")} ${String(config.value ?? "")}`.trim();
  }
  return "";
}

export const FlowNodeView = memo(function FlowNodeView(props: NodeProps) {
  const data = props.data as FlowNodeData;
  const t = (props.type ?? "llm") as FlowNodeType;
  const meta = NODE_META[t];
  const running = data.running ?? "idle";
  return (
    <div
      className={`w-44 rounded-lg border bg-white px-3 py-2 shadow-sm transition ${meta.border} ${
        props.selected ? "ring-2 ring-indigo-400" : ""
      } ${RUN_STYLE[running] ?? ""}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2.5 !w-2.5 !border-2 !border-white !bg-slate-400"
      />
      <div className="flex items-center gap-1.5">
        <span className={`rounded px-1 py-0.5 text-[9px] font-bold uppercase tracking-wide ${meta.color}`}>
          {meta.label}
        </span>
        <span className="truncate text-xs font-medium text-slate-700">
          {data.label}
        </span>
      </div>
      {data.summary ? (
        <div className="mt-1 line-clamp-2 text-[10px] leading-tight text-slate-400">
          {data.summary}
        </div>
      ) : null}
      {t === "condition" ? (
        <>
          <Handle
            id="true"
            type="source"
            position={Position.Right}
            style={{ top: "38%" }}
            className="!h-2.5 !w-2.5 !border-2 !border-white !bg-emerald-500"
          />
          <Handle
            id="false"
            type="source"
            position={Position.Right}
            style={{ top: "76%" }}
            className="!h-2.5 !w-2.5 !border-2 !border-white !bg-rose-500"
          />
          <div className="mt-1 flex justify-end gap-2 text-[9px] font-medium">
            <span className="text-emerald-600">真→</span>
            <span className="text-rose-500">假→</span>
          </div>
        </>
      ) : (
        <Handle
          type="source"
          position={Position.Right}
          className="!h-2.5 !w-2.5 !border-2 !border-white !bg-slate-400"
        />
      )}
    </div>
  );
});

export const nodeTypes: NodeTypes = {
  input: FlowNodeView,
  output: FlowNodeView,
  llm: FlowNodeView,
  condition: FlowNodeView,
};

/** 从节点库拖入时创建的默认节点定义 */
export function createDefaultNode(
  type: FlowNodeType,
  id: string,
  position: { x: number; y: number },
): FlowNodeDef {
  switch (type) {
    case "input":
      return {
        id,
        type,
        label: "输入",
        position,
        config: { fields: [{ name: "question", label: "问题", type: "text" }] },
      };
    case "output":
      return { id, type, label: "输出", position, config: { output_fields: [] } };
    case "condition":
      return {
        id,
        type,
        label: "条件",
        position,
        config: { field: "", operator: "is_not_empty", value: "" },
      };
    case "llm":
      return {
        id,
        type,
        label: "LLM",
        position,
        config: {
          system_prompt: "你是一个乐于助人的助手。",
          prompt_template: "请回答：{question}",
          output_field: "answer",
          model: "",
          temperature: 0.3,
        },
      };
  }
}

export function flowNodeToCanvas(def: FlowNodeDef): FlowCanvasNode {
  return {
    id: def.id,
    type: def.type,
    position: def.position,
    data: {
      label: def.label,
      config: def.config,
      running: "idle",
      summary: nodeSummary(def.type, def.config),
    },
  };
}
