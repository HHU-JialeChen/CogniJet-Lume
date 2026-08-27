"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  MarkerType,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react";
import {
  deleteFlow,
  getFlow,
  runFlow,
  updateFlow,
  validateFlow,
  type FlowDefinitionBody,
  type FlowEdgeDef,
  type FlowNodeType,
  type FlowRunEvent,
} from "@/lib/api";
import FlowCanvas from "./FlowCanvas";
import NodePalette from "./NodePalette";
import Inspector from "./Inspector";
import RunPanel, { type LogEntry } from "./RunPanel";
import {
  NODE_META,
  createDefaultNode,
  flowNodeToCanvas,
  nodeSummary,
  type FlowCanvasNode,
  type FlowNodeData,
} from "./nodes";

interface Props {
  flowId: number;
}

function FlowEditorInner({ flowId }: Props) {
  const router = useRouter();
  const [nodes, setNodes, rawNodesChange] = useNodesState<FlowCanvasNode>([]);
  const [edges, setEdges, rawEdgesChange] = useEdgesState<Edge>([]);
  const [name, setName] = useState("未命名工作流");
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [output, setOutput] = useState<Record<string, unknown> | null>(null);
  const [tokens, setTokens] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // ---------- 加载 ----------
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const flow = await getFlow(flowId);
        if (!alive) return;
        setName(flow.name);
        setDescription(flow.description ?? "");
        const g = flow.graph;
        if (g) {
          setNodes((g.nodes ?? []).map(flowNodeToCanvas));
          setEdges(
            (g.edges ?? []).map((e: FlowEdgeDef) => ({
              id: e.id || `${e.source}-${e.target}-${e.sourceHandle ?? ""}`,
              source: e.source,
              target: e.target,
              sourceHandle: e.sourceHandle ?? undefined,
              markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
              label:
                e.sourceHandle === "true"
                  ? "真"
                  : e.sourceHandle === "false"
                    ? "假"
                    : undefined,
              labelStyle: { fill: "#94a3b8", fontSize: 10 },
            })),
          );
        }
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [flowId, setNodes, setEdges]);

  // ---------- 编辑 ----------
  const handleNodesChange: OnNodesChange = useCallback(
    (changes) => {
      rawNodesChange(changes as NodeChange<FlowCanvasNode>[]);
      setSaved(false);
    },
    [rawNodesChange],
  );
  const handleEdgesChange: OnEdgesChange = useCallback(
    (changes) => {
      rawEdgesChange(changes);
      setSaved(false);
    },
    [rawEdgesChange],
  );

  const patchNode = useCallback(
    (id: string, patch: { label?: string; config?: Record<string, unknown> }) => {
      setNodes((nds) =>
        nds.map((n) => {
          if (n.id !== id) return n;
          const config = patch.config ?? n.data.config;
          return {
            ...n,
            data: {
              ...n.data,
              label: patch.label ?? n.data.label,
              config,
              summary: nodeSummary(n.type as FlowNodeType, config),
            },
          };
        }),
      );
      setSaved(false);
    },
    [setNodes],
  );

  const handleAddNode = useCallback(
    (type: FlowNodeType, position: { x: number; y: number }) => {
      const id = `${type}_${Date.now()}`;
      const def = createDefaultNode(type, id, position);
      setNodes((nds) => [...nds, flowNodeToCanvas(def)]);
      setSelectedId(id);
      setSaved(false);
    },
    [setNodes],
  );

  const handleConnect = useCallback(
    (c: Connection) => {
      setEdges((eds) =>
        addEdge(
          { ...c, markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 } },
          eds,
        ),
      );
      setSaved(false);
    },
    [setEdges],
  );

  const handleDeleteNode = useCallback(
    (id: string) => {
      setNodes((nds) => nds.filter((n) => n.id !== id));
      setEdges((eds) => eds.filter((e) => e.source !== id && e.target !== id));
      setSelectedId(null);
      setSaved(false);
    },
    [setNodes, setEdges],
  );

  const markNode = useCallback(
    (id: string, running: FlowNodeData["running"]) => {
      setNodes((nds) =>
        nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, running } } : n)),
      );
    },
    [setNodes],
  );

  const resetNodeStatus = useCallback(() => {
    setNodes((nds) =>
      nds.map((n) => ({ ...n, data: { ...n.data, running: "idle" as const } })),
    );
  }, [setNodes]);

  // ---------- 派生数据 ----------
  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) ?? null,
    [nodes, selectedId],
  );

  const availableFields = useMemo(() => {
    const s = new Set<string>();
    for (const n of nodes) {
      if (n.type === "input") {
        const fields = Array.isArray(n.data.config.fields)
          ? (n.data.config.fields as { name?: string }[])
          : [];
        for (const f of fields) if (f?.name) s.add(f.name);
      } else if (n.type === "llm") {
        const out = String(n.data.config.output_field ?? "").trim();
        if (out) s.add(out);
      }
    }
    return [...s];
  }, [nodes]);

  const inputFields = useMemo(() => {
    const inNode = nodes.find((n) => n.type === "input");
    if (!inNode) return [];
    const fields = Array.isArray(inNode.data.config.fields)
      ? (inNode.data.config.fields as { name?: string; label?: string }[])
      : [];
    return fields
      .filter((f) => f?.name)
      .map((f) => ({ name: f!.name!, label: f?.label ?? "" }));
  }, [nodes]);

  // ---------- 保存 / 校验 / 运行 ----------
  const toBody = useCallback((): FlowDefinitionBody => {
    return {
      name,
      description,
      nodes: nodes.map((n) => ({
        id: n.id,
        type: n.type as FlowNodeType,
        label: n.data.label || NODE_META[n.type as FlowNodeType].label,
        position: n.position,
        config: n.data.config,
      })),
      edges: edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
      })),
    };
  }, [name, description, nodes, edges]);

  const pushLog = useCallback(
    (kind: LogEntry["kind"], text: string, node?: string) => {
      setLogs((ls) => [...ls, { kind, text, node }]);
    },
    [],
  );

  const appendText = useCallback(
    (node: string | null | undefined, text: string) => {
      setLogs((ls) => {
        const last = ls[ls.length - 1];
        if (last && last.kind === "text" && last.node === (node ?? "")) {
          return [...ls.slice(0, -1), { ...last, text: last.text + text }];
        }
        return [...ls, { kind: "text", node: node ?? "", text }];
      });
    },
    [],
  );

  const handleSave = useCallback(async (): Promise<boolean> => {
    try {
      await updateFlow(flowId, toBody());
      setSaved(true);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  }, [flowId, toBody]);

  const handleValidate = useCallback(async () => {
    const ok = await handleSave();
    if (!ok) return;
    try {
      const res = await validateFlow(flowId);
      if (res.valid) {
        pushLog("done", "校验通过");
      } else {
        setError(res.errors.join("；"));
        pushLog("error", "校验失败：" + res.errors.join("；"));
      }
    } catch (e) {
      setError(String(e));
    }
  }, [handleSave, flowId, pushLog]);

  const handleRun = useCallback(
    async (inputs: Record<string, unknown>) => {
      if (running) return;
      const ok = await handleSave();
      if (!ok) return;
      setLogs([]);
      setOutput(null);
      setTokens(0);
      setError(null);
      resetNodeStatus();
      const abort = new AbortController();
      abortRef.current = abort;
      setRunning(true);
      try {
        await runFlow(
          flowId,
          { inputs },
          (ev: FlowRunEvent) => {
            switch (ev.type) {
              case "started":
                pushLog("info", "工作流开始执行");
                break;
              case "node_start":
                if (ev.node) {
                  markNode(ev.node, "active");
                  pushLog("node", "开始执行", ev.node);
                }
                break;
              case "node_done":
                if (ev.node) markNode(ev.node, "done");
                break;
              case "delta":
                appendText(ev.node ?? "", ev.text);
                break;
              case "done":
                setOutput(ev.output);
                setTokens(ev.tokens);
                pushLog("done", `执行完成 · ${ev.tokens} tokens`);
                break;
              case "error":
                pushLog("error", ev.message);
                break;
            }
          },
          abort.signal,
        );
      } catch (e) {
        pushLog("error", String(e));
      } finally {
        setRunning(false);
      }
    },
    [running, handleSave, flowId, pushLog, markNode, appendText, resetNodeStatus],
  );

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    setRunning(false);
    pushLog("info", "已停止");
  }, [pushLog]);

  const handleDeleteFlow = useCallback(async () => {
    if (!confirm("确定删除该工作流？")) return;
    await deleteFlow(flowId);
    router.push("/flows");
  }, [flowId, router]);

  if (loading) {
    return <div className="flex h-64 items-center justify-center text-sm text-slate-400">加载中…</div>;
  }

  return (
    <div className="-m-6 flex h-[calc(100vh-64px)] flex-col bg-slate-50">
      {/* 顶部工具栏 */}
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <button
          onClick={() => router.push("/flows")}
          className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
          title="返回列表"
        >
          ←
        </button>
        <input
          className="w-48 rounded-md border border-slate-200 px-2 py-1 text-sm font-medium outline-none focus:border-indigo-400"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
          }}
        />
        <input
          className="min-w-0 flex-1 rounded-md border border-transparent px-2 py-1 text-xs text-slate-400 outline-none focus:border-indigo-400"
          value={description}
          placeholder="工作流描述…"
          onChange={(e) => {
            setDescription(e.target.value);
            setSaved(false);
          }}
        />
        <span className={`text-[10px] ${saved ? "text-slate-300" : "text-amber-500"}`}>
          {saved ? "已保存" : "未保存"}
        </span>
        <button
          onClick={handleValidate}
          className="rounded-md border border-slate-200 px-3 py-1 text-xs text-slate-600 hover:bg-slate-50"
        >
          校验
        </button>
        <button
          onClick={handleSave}
          className="rounded-md bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700"
        >
          保存
        </button>
        <button
          onClick={handleDeleteFlow}
          className="rounded-md px-2 py-1 text-xs text-red-400 hover:bg-red-50 hover:text-red-600"
        >
          删除
        </button>
      </div>

      {error && (
        <div className="shrink-0 border-b border-red-100 bg-red-50 px-4 py-1.5 text-xs text-red-600">
          {error}
          <button className="ml-2 text-red-400 hover:text-red-600" onClick={() => setError(null)}>
            关闭
          </button>
        </div>
      )}

      {/* 编辑区 */}
      <div className="flex min-h-0 flex-1">
        <NodePalette />
        <div className="min-w-0 flex-1">
          <FlowCanvas
            nodes={nodes}
            edges={edges}
            onNodesChange={handleNodesChange}
            onEdgesChange={handleEdgesChange}
            onConnect={handleConnect}
            onNodeClick={(n: Node) => setSelectedId(n.id)}
            onAddNode={handleAddNode}
          />
        </div>
        <Inspector
          node={selectedNode}
          availableFields={availableFields}
          onChangeLabel={(id, label) => patchNode(id, { label })}
          onChangeConfig={(id, config) => patchNode(id, { config })}
          onDelete={handleDeleteNode}
        />
      </div>

      {/* 运行面板 */}
      <RunPanel
        inputFields={inputFields}
        running={running}
        logs={logs}
        output={output}
        tokens={tokens}
        onRun={handleRun}
        onStop={handleStop}
      />
    </div>
  );
}

export default function FlowEditor(props: Props) {
  return (
    <ReactFlowProvider>
      <FlowEditorInner {...props} />
    </ReactFlowProvider>
  );
}
