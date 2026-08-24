"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { GraphChart, type GraphSeriesOption } from "echarts/charts";
import { LegendComponent, TooltipComponent, type TooltipComponentOption } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { GraphEdge, GraphNode } from "@/lib/api";

echarts.use([GraphChart, TooltipComponent, LegendComponent, CanvasRenderer]);

type ECOption = echarts.ComposeOption<GraphSeriesOption | TooltipComponentOption>;

const EDGE_LABEL: Record<string, string> = {
  contains: "文档包含分块",
  adjacent: "相邻分块（前后文）",
  tagged: "标签关联",
  parent: "分块母子关系（子块 → 母块）",
};

/** 图谱节点类别：在原有基础上增加「母块」，用于形状上与子块区分 */
type GraphNodeType = GraphNode["type"] | "parentChunk";
const TYPE_ORDER: GraphNodeType[] = ["document", "chunk", "tag", "parentChunk"];
const TYPE_META: Record<
  GraphNodeType,
  { label: string; color: string; symbol: string; size: number; showLabel: boolean }
> = {
  document: { label: "文档", color: "#4f46e5", symbol: "roundRect", size: 30, showLabel: true },
  chunk: { label: "分块", color: "#f59e0b", symbol: "circle", size: 13, showLabel: false },
  tag: { label: "标签", color: "#9333ea", symbol: "diamond", size: 12, showLabel: true },
  // 母块：方形（与子块圆形区分），金色填充 + 深琥珀虚线描边
  parentChunk: { label: "母块", color: "#f59e0b", symbol: "rect", size: 18, showLabel: false },
};

interface Props {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** 需要高亮的节点 id（如检索命中的分块） */
  highlightIds?: Set<string>;
  onSelect?: (node: GraphNode) => void;
  /** 点击图谱空白区域（未命中任何节点/连线）时触发，可用于关闭详情卡片 */
  onBackgroundClick?: () => void;
}

const short = (s: string, n = 16) => (s.length > n ? s.slice(0, n) + "…" : s);

/** 基于 echarts force 布局的知识图谱（文档 → 分块 → 标签）。 */
export default function KnowledgeGraph({ nodes, edges, highlightIds, onSelect, onBackgroundClick }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  // 图谱缩放级别：roam 改为 move（仅拖拽平移），缩放交给按钮 / Ctrl+滚轮控制，
  // 避免图谱滚轮缩放与页面/列表上下滚动互相冲突
  const zoomRef = useRef(1);

  const applyZoom = useCallback((factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const next = Math.min(6, Math.max(0.2, zoomRef.current * factor));
    zoomRef.current = next;
    chart.setOption({ series: [{ zoom: next }] });
  }, []);

  const resetZoom = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    zoomRef.current = 1;
    chart.setOption({ series: [{ zoom: 1, center: ["50%", "50%"] }] });
  }, []);

  // 初始化图表
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el);
    chartRef.current = chart;

    const doResize = () => {
      try {
        chart.resize();
      } catch {
        /* ignore */
      }
    };
    const onWindowResize = () => doResize();
    window.addEventListener("resize", onWindowResize);

    // 图谱不再用滚轮直接缩放：普通滚轮滚动页面，按住 Ctrl/Cmd 滚动可缩放图谱
    const onZrWheel = (e: unknown) => {
      const ev = (e as { event?: WheelEvent }).event;
      if (!ev || (!ev.ctrlKey && !ev.metaKey)) return;
      ev.preventDefault();
      const next = Math.min(6, Math.max(0.2, zoomRef.current * (ev.deltaY < 0 ? 1.12 : 1 / 1.12)));
      zoomRef.current = next;
      chart.setOption({ series: [{ zoom: next }] });
    };
    chart.getZr().on("wheel", onZrWheel);

    // 光标提示：echarts 默认只在命中节点/连线时显示 move 光标，
    // 图放大超出画布后，空白区域没有任何手势提示，用户误以为无法拖动。
    // 这里让空白处显示「小手（grab）」，拖动中显示「抓取（grabbing）」。
    // draggable=false 后全画布统一为视图平移，光标状态与拖拽完全同步。
    const zr = chart.getZr();
    let dragging = false;
    const setZrCursor = (c: string) => {
      try {
        zr.setCursorStyle(c);
      } catch {
        /* echarts/zrender 个别版本无此方法时忽略 */
      }
    };
    const onZrMouseDown = () => {
      dragging = true;
      setZrCursor("grabbing");
    };
    const onZrMouseUp = () => {
      dragging = false;
      setZrCursor("grab");
    };
    const onZrMouseMove = (e: { target?: unknown }) => {
      // 拖动中始终抓取手势，避免中途命中图形导致光标闪烁
      if (dragging) {
        setZrCursor("grabbing");
        return;
      }
      // 空白处（未命中节点/连线）显示可拖动手势；图形上交给 echarts 默认样式
      if (!e.target) setZrCursor("grab");
    };
    const onZrGlobalOut = () => {
      dragging = false;
    };
    zr.on("mousedown", onZrMouseDown);
    zr.on("mouseup", onZrMouseUp);
    zr.on("mousemove", onZrMouseMove);
    zr.on("globalout", onZrGlobalOut);

    // 监听容器尺寸变化（tab 切换、布局变化等）
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => doResize());
      observer.observe(el);
    }

    return () => {
      window.removeEventListener("resize", onWindowResize);
      observer?.disconnect();
      chart.getZr().off("wheel", onZrWheel);
      zr.off("mousedown", onZrMouseDown);
      zr.off("mouseup", onZrMouseUp);
      zr.off("mousemove", onZrMouseMove);
      zr.off("globalout", onZrGlobalOut);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  // 数据更新
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    setRenderError(null);
    // setOption(notMerge) 会重置 roam 状态（zoom 回到 1），同步本地缩放记录
    zoomRef.current = 1;
    const highlight = highlightIds ?? new Set<string>();

    const data = nodes.map((n) => {
      // 母块（已拆分为子块，通常 excluded）：方形，与子块圆形在形状上区分
      const isParent = n.meta?.parent === true;
      // 子块：有母块的细分块，保持圆形
      const isChild = n.type === "chunk" && n.meta?.parent_id != null;
      const cat: GraphNodeType = isParent ? "parentChunk" : n.type;
      const meta = TYPE_META[cat];
      return {
        id: n.id,
        name: n.label,
        category: TYPE_ORDER.indexOf(cat),
        symbol: meta.symbol,
        symbolSize: meta.size,
        itemStyle: {
          color: meta.color,
          // 母块（方形）用深琥珀虚线描边，突出方形轮廓
          ...(isParent ? { borderColor: "#b45309", borderWidth: 1.5, borderType: "dashed" as const } : {}),
          // 待嵌入子块用蓝色虚线描边（未入库检索，语义上与已入库块区分）
          ...(n.type === "chunk" && n.meta?.status === "to_embed" && !isParent
            ? { borderColor: "#3b82f6", borderWidth: 1.5, borderType: "dashed" as const }
            : {}),
          ...(highlight.has(n.id) ? { borderColor: "#dc2626", borderWidth: 3 } : {}),
        },
        label: {
          show: meta.showLabel,
          formatter: (p: { name?: string; value?: unknown }) => short(String(p?.name ?? "")),
        },
        _meta: n,
      };
    });
    // 节点 id → 节点 / 标签，供边上 tooltip 与章节标签使用
    const nodeById = new Map<string, GraphNode>();
    nodes.forEach((n) => nodeById.set(n.id, n));
    const nodeLabel = new Map<string, string>();
    nodes.forEach((n) => nodeLabel.set(n.id, n.label));

    const links = edges.map((e) => {
      const style =
        e.kind === "contains"
          ? { color: "#94a3b8", width: 1.1, opacity: 0.5, type: "solid" as const }
          : e.kind === "parent"
            ? { color: "#f59e0b", width: 1.5, opacity: 0.7, type: "dashed" as const }
            : { color: "#a855f7", width: 0.8, opacity: 0.35, type: "solid" as const };
      // 文档→分块边上直接标注所属章节，便于顺着论文寻找相关信息
      let label: Record<string, unknown> | undefined;
      if (e.kind === "contains") {
        const sec = nodeById.get(e.target)?.meta?.section;
        if (typeof sec === "string" && sec.trim()) {
          label = {
            show: true,
            formatter: short(sec.trim(), 12),
            color: "#64748b",
            fontSize: 9,
            position: "middle",
            distance: 3,
          };
        }
      }
      return {
        source: e.source,
        target: e.target,
        kind: e.kind,
        lineStyle: style,
        ...(label ? { label } : {}),
      };
    });

    const option: ECOption = {
      backgroundColor: "transparent",
      tooltip: {
        backgroundColor: "rgba(15,23,42,.92)",
        borderColor: "rgba(148,163,184,.3)",
        textStyle: { color: "#e2e8f0", fontSize: 12 },
        formatter: (p) => {
          const pp = p as {
            dataType?: string;
            data?: { _meta?: GraphNode; name?: string; source?: string; target?: string; kind?: string };
          };
          const d = pp.data;
          // 边：展示两端节点与关系类型，方便顺图寻踪
          if (pp.dataType === "edge" && d) {
            const rel = EDGE_LABEL[d.kind ?? ""] ?? "关联";
            const src = short(nodeLabel.get(d.source ?? "") ?? d.source ?? "?", 20);
            const tgt = short(nodeLabel.get(d.target ?? "") ?? d.target ?? "?", 20);
            return `<span style="color:#93c5fd">🔗 ${rel}</span><br/><span style="color:#94a3b8">${src}</span> → <span style="color:#e2e8f0">${tgt}</span>`;
          }
          const meta = d?._meta;
          if (!meta) return "";
          const title =
            meta.type === "document"
              ? `📄 ${meta.label}`
              : meta.type === "tag"
                ? `# ${meta.label}`
                : `§ ${short(meta.label, 40)}`;
          const lines = [title];
          if (meta.type === "chunk") {
            // 形状含义提示：母块方形、子块圆形
            if (meta.meta?.parent === true) lines.push(`<span style="color:#b45309">▣ 母块（已拆分为子块）</span>`);
            else if (meta.meta?.parent_id != null) lines.push(`<span style="color:#d97706">● 子块</span>`);
            lines.push(
              `<span style="color:#94a3b8">文档:</span> ${short(meta.meta?.document_title ? String(meta.meta.document_title) : "", 24) || "—"}`,
            );
            if (meta.meta?.section) lines.push(`<span style="color:#94a3b8">章节:</span> ${meta.meta.section}`);
            if (meta.meta?.page_index != null)
              lines.push(`<span style="color:#94a3b8">页码:</span> ${Number(meta.meta.page_index) + 1}`);
            if (meta.meta?.token_count != null)
              lines.push(`<span style="color:#94a3b8">token:</span> ${meta.meta.token_count}`);
          }
          if (meta.meta?.color) lines.push(`<span style="color:${meta.meta.color}">●</span>`);
          return lines.join("<br/>");
        },
      },
      legend: {
        // 图例图标与节点形状一致，便于识别母块（方形）/子块（圆形）
        data: TYPE_ORDER.map((t) => ({ name: TYPE_META[t].label, icon: TYPE_META[t].symbol })),
        textStyle: { color: "#64748b", fontSize: 12 },
        top: 0,
        left: 8,
        itemWidth: 12,
        itemHeight: 12,
      },
      series: [
        {
          type: "graph",
          layout: "force",
          // 仅允许拖拽平移；缩放由右上角按钮 / Ctrl+滚轮控制，普通滚轮留给页面滚动
          roam: "move",
          // 必须关闭节点独立拖拽：draggable=true 会抢占鼠标（按下命中节点时拖动单节点、
          // force 重排整个图），导致视图平移经常失效且卡顿。
          // draggable=false 时全画布（含节点上）统一平移视图
          draggable: false,
          data,
          links,
          categories: TYPE_ORDER.map((t) => ({
            name: TYPE_META[t].label,
            itemStyle: { color: TYPE_META[t].color },
          })),
          force: { repulsion: 260, edgeLength: [70, 180], gravity: 0.08, friction: 0.6 },
          emphasis: {
            focus: "adjacency",
            label: { show: true, fontSize: 12, color: "#0f172a" },
            lineStyle: { width: 2.4, opacity: 0.9 },
          },
          label: { color: "#475569", fontSize: 10, position: "bottom", distance: 2 },
          lineStyle: { color: "#cbd5e1", width: 1, opacity: 0.55, curveness: 0.06 },
          edgeSymbol: ["none", "arrow"],
          edgeSymbolSize: 5,
          animation: false,
        },
      ],
    };

    try {
      chart.setOption(option, true);
      chart.resize();
    } catch (e) {
      console.error("[KnowledgeGraph] setOption failed:", e);
      setRenderError(e instanceof Error ? e.message : "图谱渲染失败");
    }

    const handler = (p: echarts.ECElementEvent) => {
      const d = p.data as { _meta?: GraphNode } | undefined;
      if (p.dataType === "node" && d?._meta) onSelect?.(d._meta);
    };
    chart.off("click");
    chart.on("click", handler);

    // 点击空白区域（未命中节点/连线）→ 关闭详情卡片。
    // 注意：off 必须传入 handler，否则会把 zrender 上 echarts 内部的 click 转发一并移除，
    // 导致节点点击事件失效。
    const onZrClick = (e: { target?: unknown }) => {
      if (!e.target) onBackgroundClick?.();
    };
    chart.getZr().off("click", onZrClick);
    chart.getZr().on("click", onZrClick);
  }, [nodes, edges, highlightIds, onSelect, onBackgroundClick]);

  const isEmpty = useMemo(() => nodes.length === 0, [nodes]);

  if (renderError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center">
        <div className="text-2xl">⚠️</div>
        <p className="text-sm font-medium text-red-600">图谱渲染失败</p>
        <p className="max-w-sm break-all text-xs text-slate-400">{renderError}</p>
      </div>
    );
  }

  if (isEmpty) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center">
        <div className="text-3xl">🕸️</div>
        <p className="text-sm font-medium text-slate-600">当前知识库图谱为空</p>
        <p className="max-w-md text-xs text-slate-400">
          请在「文献」页勾选已解析论文后点击「嵌入所选」，分块入库后即可在此查看文档-分块-标签关系图谱。
        </p>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />
      {/* 缩放控件：图谱不再用滚轮缩放，避免与页面/列表滚动冲突 */}
      <div className="absolute right-2 top-2 z-10 flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white/90 shadow-sm backdrop-blur">
        <button
          onClick={() => applyZoom(1.2)}
          title="放大（或按住 Ctrl/Cmd 滚动鼠标滚轮）"
          className="flex h-7 w-7 items-center justify-center text-sm text-slate-600 transition-colors hover:bg-slate-100"
        >
          ＋
        </button>
        <button
          onClick={() => applyZoom(1 / 1.2)}
          title="缩小"
          className="flex h-7 w-7 items-center justify-center border-t border-slate-100 text-sm text-slate-600 transition-colors hover:bg-slate-100"
        >
          －
        </button>
        <button
          onClick={resetZoom}
          title="重置视图"
          className="flex h-7 w-7 items-center justify-center border-t border-slate-100 text-sm text-slate-600 transition-colors hover:bg-slate-100"
        >
          ⟳
        </button>
      </div>
    </div>
  );
}
