"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  createFlow,
  deleteFlow,
  listFlows,
  type FlowEdgeDef,
  type FlowNodeDef,
  type FlowOut,
} from "@/lib/api";

const DEFAULT_NODES: FlowNodeDef[] = [
  {
    id: "input_1",
    type: "input",
    label: "输入",
    position: { x: 60, y: 160 },
    config: { fields: [{ name: "question", label: "问题" }] },
  },
  {
    id: "llm_1",
    type: "llm",
    label: "LLM",
    position: { x: 340, y: 160 },
    config: {
      system_prompt: "你是一个乐于助人的助手。",
      prompt_template: "请回答：{question}",
      output_field: "answer",
      model: "",
      temperature: 0.3,
    },
  },
  {
    id: "output_1",
    type: "output",
    label: "输出",
    position: { x: 620, y: 160 },
    config: { output_fields: ["answer"] },
  },
];
const DEFAULT_EDGES: FlowEdgeDef[] = [
  { id: "e1", source: "input_1", target: "llm_1", sourceHandle: null },
  { id: "e2", source: "llm_1", target: "output_1", sourceHandle: null },
];

export default function FlowsPage() {
  const router = useRouter();
  const [flows, setFlows] = useState<FlowOut[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setFlows(await listFlows());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = useCallback(async () => {
    const flow = await createFlow({
      name: "新工作流",
      description: "",
      nodes: DEFAULT_NODES,
      edges: DEFAULT_EDGES,
    });
    router.push(`/flows/${flow.id}`);
  }, [router]);

  const handleDelete = useCallback(
    async (id: number, e: React.MouseEvent) => {
      e.stopPropagation();
      if (!confirm("确定删除该工作流？")) return;
      await deleteFlow(id);
      load();
    },
    [load],
  );

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-800">Agent 工作流</h1>
          <p className="mt-0.5 text-xs text-slate-400">
            基于 LangGraph 的可视化多步骤 Agent 工作流
          </p>
        </div>
        <button
          onClick={handleCreate}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
        >
          + 新建工作流
        </button>
      </div>

      {loading ? (
        <p className="py-12 text-center text-sm text-slate-400">加载中…</p>
      ) : flows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white py-16 text-center">
          <p className="text-sm text-slate-500">还没有工作流</p>
          <p className="mt-1 text-xs text-slate-400">
            点击「新建工作流」，拖拽节点即可搭建第一个 Agent
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {flows.map((f) => (
            <div
              key={f.id}
              onClick={() => router.push(`/flows/${f.id}`)}
              className="group cursor-pointer rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-indigo-200 hover:shadow"
            >
              <div className="flex items-start justify-between">
                <h3 className="truncate text-sm font-semibold text-slate-700">
                  {f.name}
                </h3>
                <button
                  onClick={(e) => handleDelete(f.id, e)}
                  className="ml-2 shrink-0 text-xs text-slate-300 opacity-0 transition group-hover:opacity-100 hover:text-red-500"
                  title="删除"
                >
                  删除
                </button>
              </div>
              <p className="mt-1 line-clamp-2 min-h-[2rem] text-xs leading-relaxed text-slate-400">
                {f.description || "（无描述）"}
              </p>
              <div className="mt-3 flex items-center justify-between text-[10px] text-slate-300">
                <span>{f.graph?.nodes?.length ?? 0} 个节点</span>
                <span>更新于 {new Date(f.updated_at).toLocaleString("zh-CN")}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
