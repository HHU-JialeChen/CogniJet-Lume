"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  api,
  ExploreFacets,
  GraphEdge,
  GraphNode,
  LibraryGraph,
  LibrarySearchResponse,
  SearchHit,
  SearchFilter,
} from "@/lib/api";
import KnowledgeGraph from "./KnowledgeGraph";

interface Props {
  libraryId: number;
  libraryName: string;
}

const SOURCE_LABEL: Record<string, string> = { auto: "自动分块", manual: "手动分块" };

// 余弦相似度 [-1,1] → 百分比；rerank 分数为 [0,1] 直接放大
const pct = (score: number, reranked?: boolean) =>
  Math.round((reranked ? score : (score + 1) / 2) * 100);

function ScoreBar({ score, reranked, label }: { score: number; reranked?: boolean; label?: string }) {
  const p = pct(score, reranked);
  const color = p >= 75 ? "bg-emerald-500" : p >= 55 ? "bg-amber-500" : "bg-slate-300";
  return (
    <div className="flex items-center gap-1.5" title={label ? `${label} ${p}%` : undefined}>
      {label && <span className="text-[10px] text-slate-400">{label}</span>}
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${p}%` }} />
      </div>
      <span className="w-9 text-right text-[11px] tabular-nums text-slate-500">{p}%</span>
    </div>
  );
}

function HitCard({ hit, expanded, onToggle }: { hit: SearchHit; expanded: boolean; onToggle: () => void }) {
  return (
    <div
      className={`rounded-xl border p-3.5 transition-colors ${
        expanded ? "border-accent/50 bg-accent/[0.03]" : "border-slate-200 hover:border-accent/40"
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex h-6 min-w-6 items-center justify-center rounded-md bg-indigo-600 px-1.5 text-xs font-semibold text-white">
          {hit.rank}
        </span>
        <Link
          href={`/reader/${hit.document_id}`}
          className="text-sm font-medium text-slate-800 hover:text-accent"
        >
          {hit.document_title || `文档 #${hit.document_id}`}
        </Link>
        <span className="text-xs text-slate-400">
          {hit.section || "未分类"}
          {hit.page_index != null && ` · 第 ${hit.page_index + 1} 页`}
          {hit.source && ` · ${SOURCE_LABEL[hit.source] ?? hit.source}`}
        </span>
        <div className="ml-auto flex items-center gap-3">
          {hit.tags.length > 0 && (
            <div className="flex gap-1">
              {hit.tags.slice(0, 4).map((t) => (
                <span key={t} className="rounded-full bg-purple-50 px-2 py-0.5 text-[11px] text-purple-700">
                  {t}
                </span>
              ))}
            </div>
          )}
          {hit.reranked && (
            <span className="rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent" title="该结果经过 rerank 精排">
              精排
            </span>
          )}
          {hit.reranked && hit.vec_score != null && (
            <span className="text-[10px] text-slate-400" title="向量相似度：embedding 余弦相似度归一化后的百分比（粗排得分）">
              向量相似度 {pct(hit.vec_score, false)}%
            </span>
          )}
          <ScoreBar
            score={hit.score}
            reranked={hit.reranked}
            label={hit.reranked ? "精排分数" : "向量相似度"}
          />
        </div>
      </div>
      <p className={`mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-slate-600 ${expanded ? "" : "line-clamp-3"}`}>
        {hit.content}
      </p>
      <div className="mt-2 flex items-center gap-3 text-[11px] text-slate-400">
        <span>token {hit.token_count}</span>
        {hit.char_start != null && hit.char_end != null && (
          <span>
            字符 {hit.char_start}–{hit.char_end}
          </span>
        )}
        {hit.remark && <span className="truncate">备注：{hit.remark}</span>}
        <button onClick={onToggle} className="ml-auto text-accent hover:underline">
          {expanded ? "收起" : "展开全文"}
        </button>
      </div>
    </div>
  );
}

const EMPTY_FILTERS: SearchFilter = { sources: [], tags: [], belongings: [], document_ids: [] };

/** 知识库探索面板：多维语义检索 + 图谱可视化。 */
export default function ExplorePanel({ libraryId, libraryName }: Props) {
  const [facets, setFacets] = useState<ExploreFacets | null>(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<SearchFilter>(EMPTY_FILTERS);
  const [results, setResults] = useState<LibrarySearchResponse | null>(null);
  const [graph, setGraph] = useState<LibraryGraph | null>(null);
  // 聚焦文档时按 document_id 拉取的该论文完整子图（全部非草稿分块，含母块/子块发散关系）
  const [focusGraph, setFocusGraph] = useState<LibraryGraph | null>(null);
  const [view, setView] = useState<"list" | "graph">("list");
  const [searching, setSearching] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<GraphNode | null>(null);
  // 错误横幅 5s 后自动消失
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(null), 5000);
    return () => window.clearTimeout(t);
  }, [error]);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  // 命中高亮数：0 = 全部
  const [hitLimit, setHitLimit] = useState(1);
  // 检索返回的命中分块数（top_k），可手动填写
  const [hitCount, setHitCount] = useState(12);
  // 是否启用二阶段精排（rerank）：始终复用 Embedding Key；未配置 Embedding Key 时后端自动降级为纯向量检索
  const [rerankEnabled, setRerankEnabled] = useState(true);
  // 图谱聚焦：仅展示某 tag / 某文档的关联节点（null = 全库）
  const [focus, setFocus] = useState<{ type: "tag" | "document"; nodeId: string; label: string } | null>(null);
  // 图谱所属过滤：仅渲染该所属的分块及其关联节点（null = 不按所属过滤）
  const [belongingFocus, setBelongingFocus] = useState<string | null>(null);
  // 展示的边类型
  const [edgeKinds, setEdgeKinds] = useState<Set<GraphEdge["kind"]>>(
    new Set(["contains", "tagged", "parent"]),
  );

  // 聚焦文档 / 标签 / 所属时：按 document_id / tag_id / section 重新拉取完整子图
  // （limit 放宽至 500），以该实体为中心展示其关联节点；无聚焦时使用全库图谱
  useEffect(() => {
    if (!focus && !belongingFocus) {
      setFocusGraph(null);
      return;
    }
    let param: string;
    if (focus?.type === "document") {
      const id = Number(focus.nodeId.replace(/^doc-/, ""));
      if (!Number.isFinite(id)) return;
      param = `document_id=${id}`;
    } else if (focus?.type === "tag") {
      const id = Number(focus.nodeId.replace(/^tag-/, ""));
      if (!Number.isFinite(id)) return;
      param = `tag_id=${id}`;
    } else if (belongingFocus) {
      param = `section=${encodeURIComponent(belongingFocus)}`;
    } else {
      return;
    }
    let cancelled = false;
    api
      .get<LibraryGraph>(
        `/api/v1/libraries/${libraryId}/graph?${param}&limit=500`,
      )
      .then((g) => !cancelled && setFocusGraph(g))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [focus, belongingFocus, libraryId]);

  // 切换知识库：重置状态并加载维度 + 全库图谱
  useEffect(() => {
    setQuery("");
    setFilters(EMPTY_FILTERS);
    setResults(null);
    setSelected(null);
    setFocus(null);
    setFocusGraph(null);
    setBelongingFocus(null);
    setHitLimit(1);
    setHitCount(12);
    setExpandedIds(new Set());
    setError(null);
    setView("list");
    setLoading(true);
    let cancelled = false;

    Promise.all([
      api.get<ExploreFacets>(`/api/v1/libraries/${libraryId}/explore/facets`),
      api.get<LibraryGraph>(`/api/v1/libraries/${libraryId}/graph?limit=200`),
    ])
      .then(([f, g]) => {
        if (cancelled) return;
        setFacets(f);
        setGraph(g);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "加载失败"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [libraryId]);

  const doSearch = useCallback(async () => {
    const q = query.trim();
    if (!q || searching) return;
    setSearching(true);
    setError(null);
    try {
      const k = Math.max(1, Math.min(200, Math.floor(hitCount) || 12));
      const r = await api.post<LibrarySearchResponse>(`/api/v1/libraries/${libraryId}/search`, {
        query: q,
        top_k: k,
        filters,
        rerank: rerankEnabled,
      });
      setResults(r);
      setView("list");
      setSelected(null);
      // 图谱保持全库数据：命中分块通过 highlightIds 高亮，便于在整体结构中定位
    } catch (e) {
      setError(e instanceof Error ? e.message : "检索失败");
    } finally {
      setSearching(false);
    }
  }, [libraryId, query, filters, searching, hitCount, rerankEnabled]);

  const reset = useCallback(() => {
    setQuery("");
    setFilters(EMPTY_FILTERS);
    setResults(null);
    setSelected(null);
    setFocus(null);
    setFocusGraph(null);
    setBelongingFocus(null);
    setHitLimit(1);
    setHitCount(12);
    setError(null);
    api
      .get<LibraryGraph>(`/api/v1/libraries/${libraryId}/graph?limit=200`)
      .then(setGraph)
      .catch(() => undefined);
  }, [libraryId]);

  const toggleIn = useCallback(<T,>(key: keyof SearchFilter, value: T) => {
    setFilters((f) => {
      const arr = f[key] as unknown as T[];
      const next = arr.includes(value) ? arr.filter((x) => x !== value) : [...arr, value];
      return { ...f, [key]: next };
    });
  }, []);

  const hasFilter = useMemo(
    () =>
      filters.sources.length > 0 ||
      filters.tags.length > 0 ||
      filters.belongings.length > 0 ||
      filters.document_ids.length > 0,
    [filters],
  );

  const toggleExpand = useCallback((chunkId: number) => {
    setExpandedIds((s) => {
      const next = new Set(s);
      if (next.has(chunkId)) next.delete(chunkId);
      else next.add(chunkId);
      return next;
    });
  }, []);

  // 图谱节点点击 → 详情
  const handleGraphSelect = useCallback(
    (node: GraphNode) => {
      setSelected((cur) => (cur?.id === node.id ? null : node));
    },
    [],
  );

  // 点击图谱空白区域 → 关闭详情
  const handleGraphBackgroundClick = useCallback(() => setSelected(null), []);

  const highlightIds = useMemo(() => {
    const s = new Set<string>();
    if (results) {
      const list = hitLimit > 0 ? results.results.slice(0, hitLimit) : results.results;
      list.forEach((h) => s.add(`chunk-${h.chunk_id}`));
    }
    return s;
  }, [results, hitLimit]);

  // 聚焦文档时使用该论文完整子图，否则用全库图谱
  const baseGraph = focusGraph ?? graph;

  // 图谱节点过滤：按所属过滤 / 聚焦某 tag / 某文档时，仅保留对应节点
  const visibleNodes = useMemo(() => {
    const all = baseGraph?.nodes ?? [];
    const allEdges = baseGraph?.edges ?? [];
    // 按所属过滤：优先使用以该所属为中心拉取的完整子图；失败时兜底为前端过滤
    if (belongingFocus) {
      if (focusGraph) return focusGraph.nodes;
      const keepIds = new Set<string>();
      all.forEach((n) => {
        if (n.type === "chunk" && n.meta?.section === belongingFocus) keepIds.add(n.id);
      });
      allEdges.forEach((e) => {
        if (e.kind === "contains" && keepIds.has(e.target)) keepIds.add(e.source);
        if (e.kind === "tagged") {
          if (keepIds.has(e.source)) keepIds.add(e.target);
          if (keepIds.has(e.target)) keepIds.add(e.source);
        }
      });
      const filtered = all.filter((n) => keepIds.has(n.id));
      return filtered.length >= 2 ? filtered : all;
    }
    if (!focus) return all;
    if (focusGraph) {
      // 已按 document_id / tag_id 拉取以该实体为中心的完整子图
      // （文档：论文 → 母块 → 子块发散关系；标签：关联分块 + 所属文档 + 其它标签），直接使用
      return focusGraph.nodes;
    }
    if (focus.type === "document") return all;
    const keepIds = new Set<string>([focus.nodeId]);
    // 标签兜底（子图拉取失败时）：全库图谱上的一阶邻域
    allEdges.forEach((e) => {
      if (e.source === focus.nodeId) keepIds.add(e.target);
      if (e.target === focus.nodeId) keepIds.add(e.source);
    });
    const filtered = all.filter((n) => keepIds.has(n.id));
    return filtered.length >= 2 ? filtered : all;
  }, [focus, baseGraph, focusGraph, belongingFocus]);

  // 图谱边过滤：聚焦子图内部的边 + 用户勾选的边类型
  const visibleEdges = useMemo(() => {
    const all = baseGraph?.edges ?? [];
    const ids = new Set(visibleNodes.map((n) => n.id));
    return all.filter((e) => ids.has(e.source) && ids.has(e.target) && edgeKinds.has(e.kind));
  }, [visibleNodes, baseGraph, edgeKinds]);

  const toggleEdgeKind = useCallback((k: GraphEdge["kind"]) => {
    setEdgeKinds((s) => {
      const next = new Set(s);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }, []);

  // 聚焦后可见节点的分类统计
  const visibleCounts = useMemo(() => {
    const c = { documents: 0, chunks: 0, tags: 0 };
    visibleNodes.forEach((n) => {
      if (n.type === "document") c.documents += 1;
      else if (n.type === "chunk") c.chunks += 1;
      else if (n.type === "tag") c.tags += 1;
    });
    return c;
  }, [visibleNodes]);

  const selectedHit: SearchHit | undefined = useMemo(() => {
    if (!selected || selected.type !== "chunk") return undefined;
    const cid = selected.meta?.chunk_id;
    return results?.results.find((h) => h.chunk_id === cid);
  }, [selected, results]);

  const selectedDocTitle = useMemo(() => {
    if (!selected || selected.type !== "document") return undefined;
    return selected.meta?.document_id != null
      ? facets?.documents.find((d) => d.id === Number(selected.meta?.document_id))?.title
      : undefined;
  }, [selected, facets]);

  const filterChip = (active: boolean, color?: string | null) =>
    `rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
      active
        ? "border-accent bg-accent text-white"
        : "border-slate-200 text-slate-600 hover:border-accent/50 hover:text-accent"
    }`;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-white shadow-sm">
      {/* 头部 */}
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <div>
          <h3 className="text-sm font-semibold text-slate-800">知识库探索</h3>
          <p className="mt-0.5 text-xs text-slate-400">
            {libraryName} · 向量 {facets?.total_entries ?? "—"} 条目 · 覆盖{" "}
            {facets?.document_count ?? "—"} 篇文档
            {results && (
              <span className="ml-2 text-slate-500">
                最近一次检索 {results.took_ms}ms / {results.total_scanned} 条目
              </span>
            )}
          </p>
        </div>
        <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs">
          <button
            onClick={() => setView("list")}
            className={`rounded-md px-3 py-1.5 transition-colors ${
              view === "list" ? "bg-white font-medium text-slate-800 shadow-sm" : "text-slate-500"
            }`}
          >
            检索结果
          </button>
          <button
            onClick={() => setView("graph")}
            className={`rounded-md px-3 py-1.5 transition-colors ${
              view === "graph" ? "bg-white font-medium text-slate-800 shadow-sm" : "text-slate-500"
            }`}
          >
            图谱
          </button>
        </div>
      </div>

      {/* 检索 + 过滤 */}
      <div className="space-y-2.5 border-b border-slate-100 px-5 py-3">
        <div className="flex gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && doSearch()}
            placeholder="输入检索内容，如：transformer 注意力机制、向量检索算法…"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none transition-colors focus:border-accent"
          />
          <label
            className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[11px] text-slate-400"
            title="语义检索返回的命中分块数量"
          >
            返回
            <input
              type="number"
              min={1}
              max={200}
              value={hitCount}
              onChange={(e) => setHitCount(Number(e.target.value))}
              className="w-12 bg-transparent text-sm text-slate-600 outline-none"
            />
            条
          </label>
          <button
            onClick={() => setRerankEnabled((v) => !v)}
            title="二阶段精排：向量召回后由 qwen3-rerank 在线精排（复用 Embedding Key）；未配置 Embedding Key 时自动降级为纯向量检索"
            className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[11px] transition-colors ${
              rerankEnabled
                ? "border-accent/40 bg-accent/10 text-accent"
                : "border-slate-200 text-slate-400 hover:text-slate-600"
            }`}
          >
            <span className={`inline-block h-2 w-2 rounded-full ${rerankEnabled ? "bg-accent" : "bg-slate-300"}`} />
            精排
          </button>
          <button
            onClick={doSearch}
            disabled={searching || !query.trim()}
            className="shrink-0 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {searching ? "检索中…" : "检索"}
          </button>
          <button
            onClick={reset}
            className="shrink-0 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"
          >
            重置
          </button>
        </div>

        {/* 多维过滤 */}
        {facets && facets.total_entries > 0 && (
          <div className="space-y-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-9 shrink-0 text-slate-400">所属</span>
              {facets.belongings.length === 0 && <span className="text-slate-300">分块「所属」文本框暂无内容</span>}
              {facets.belongings.map((b) => (
                <button
                  key={b.name}
                  onClick={() => toggleIn("belongings", b.name)}
                  className={filterChip(filters.belongings.includes(b.name))}
                  title={`${b.name} · ${b.count} 个分块`}
                >
                  {b.name}
                  <span className="ml-1 opacity-60">{b.count}</span>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-9 shrink-0 text-slate-400">来源</span>
              {facets.sources.map((s) => (
                <button
                  key={s.value}
                  onClick={() => toggleIn("sources", s.value)}
                  className={filterChip(filters.sources.includes(s.value))}
                >
                  {SOURCE_LABEL[s.value] ?? s.value}
                  <span className="ml-1 opacity-60">{s.count}</span>
                </button>
              ))}
            </div>

            {facets.documents.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="w-9 shrink-0 text-slate-400">文档</span>
                <select
                  value=""
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (v) toggleIn("document_ids", v);
                    else setFilters((f) => ({ ...f, document_ids: [] }));
                  }}
                  className="max-w-56 truncate rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 outline-none"
                >
                  <option value="">{filters.document_ids.length ? "已选择文档，点此更换" : "按文档过滤…"}</option>
                  {facets.documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}（{d.count}）
                    </option>
                  ))}
                </select>
                {filters.document_ids.length > 0 && (
                  <button onClick={() => setFilters((f) => ({ ...f, document_ids: [] }))} className="text-slate-400 hover:text-red-500">
                    ✕ 清除
                  </button>
                )}
              </div>
            )}
            {hasFilter && (
              <div className="flex items-center gap-2 text-slate-400">
                <span className="w-9 shrink-0" />
                <span>已应用 {filters.tags.length + filters.sources.length + filters.belongings.length + filters.document_ids.length} 个过滤条件</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {error && (
          <div className="mb-3 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-600">
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-400">加载中…</div>
        ) : facets && facets.total_entries === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 py-10 text-center">
            <div className="text-3xl">🗂️</div>
            <p className="text-sm font-medium text-slate-600">当前知识库向量库为空</p>
            <p className="max-w-md text-xs text-slate-400">
              请在上方文献列表勾选论文后点击「嵌入所选」，将分块嵌入向量库后即可在此进行语义检索与图谱可视化。
            </p>
          </div>
        ) : view === "graph" ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-slate-400">
              <span className="font-medium text-slate-500">
                {belongingFocus ? "所属图谱" : focus ? "聚焦图谱" : "全库图谱"}
              </span>
              <span>
                文档 <span className="font-semibold text-slate-600">{visibleCounts.documents}</span>
              </span>
              <span>
                分块 <span className="font-semibold text-slate-600">{visibleCounts.chunks}</span>
              </span>
              <span>
                标签 <span className="font-semibold text-slate-600">{visibleCounts.tags}</span>
              </span>
              {baseGraph?.truncated && !focus && !belongingFocus && <span className="text-amber-500">（分块过多已截断）</span>}
              {facets && facets.belongings.length > 0 && !belongingFocus && (
                <select
                  value=""
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v) {
                      setBelongingFocus(v);
                      setFocus(null);
                    }
                  }}
                  className="max-w-40 truncate rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 outline-none"
                  title="以该所属为中心展示其分块与关联节点"
                >
                  <option value="">以所属为中心…</option>
                  {facets.belongings.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name}（{b.count}）
                    </option>
                  ))}
                </select>
              )}
              {belongingFocus && (
                <button
                  onClick={() => setBelongingFocus(null)}
                  title="清除所属过滤，回到全库图谱"
                  className="flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 hover:bg-emerald-100"
                >
                  {belongingFocus}
                  <span className="text-emerald-400">✕</span>
                </button>
              )}
              {focus && (
                <button
                  onClick={() => setFocus(null)}
                  title="清除聚焦，回到全库图谱"
                  className="flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-medium text-indigo-600 hover:bg-indigo-100"
                >
                  {focus.type === "tag" ? `#${focus.label}` : `📄 ${focus.label}`}
                  <span className="text-indigo-400">✕</span>
                </button>
              )}
              {results && results.results.length > 0 && (
                <label
                  className="flex items-center gap-1.5 rounded-full border border-slate-200 px-2 py-0.5"
                  title="仅高亮得分最高的前 N 个命中分块（0 = 全部高亮）"
                >
                  高亮
                  <input
                    type="number"
                    min={0}
                    max={results.results.length}
                    value={hitLimit}
                    onChange={(e) => setHitLimit(Math.max(0, Math.floor(Number(e.target.value)) || 0))}
                    className="w-11 bg-transparent text-[11px] text-slate-600 outline-none"
                  />
                  <span className="text-slate-400">
                    /{results.results.length} 命中
                  </span>
                </label>
              )}
              <span className="ml-auto hidden items-center gap-1.5 sm:flex">
                {(
                  [
                    ["contains", "包含边", "bg-slate-200"],
                    ["tagged", "标签", "bg-purple-200"],
                    ["parent", "母子边", "bg-amber-200"],
                  ] as [GraphEdge["kind"], string, string][]
                ).map(([k, name, onColor]) => {
                  const on = edgeKinds.has(k);
                  return (
                    <button
                      key={k}
                      onClick={() => toggleEdgeKind(k)}
                      title={`显示「${name}」关系边`}
                      className={`rounded-full border px-2 py-0.5 transition-colors ${
                        on
                          ? `${onColor} border-transparent text-slate-700`
                          : "border-slate-200 text-slate-400 hover:border-slate-300"
                      }`}
                    >
                      {name}
                    </button>
                  );
                })}
                <span className="ml-1 hidden text-slate-300 lg:inline">拖动画布平移 · 滚轮滚动页面 · Ctrl+滚轮或按钮缩放 · 点节点看详情</span>
              </span>
            </div>
            <div className="relative h-[440px] overflow-hidden rounded-xl border border-slate-100 bg-gradient-to-br from-slate-50/60 to-white">
              <KnowledgeGraph
                nodes={visibleNodes}
                edges={visibleEdges}
                highlightIds={highlightIds}
                onSelect={handleGraphSelect}
                onBackgroundClick={handleGraphBackgroundClick}
              />
            {(selected || selectedHit) && (
              <div className="absolute inset-y-2 right-2 z-10 flex w-80 max-w-[calc(100%-1rem)] flex-col overflow-y-auto rounded-xl border border-slate-100 bg-white p-4 shadow-lg">
                {selected?.type === "chunk" ? (
                  <>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-amber-600">分块详情</span>
                      <button onClick={() => setSelected(null)} className="text-slate-300 hover:text-slate-500">
                        ✕
                      </button>
                    </div>
                    {(() => {
                      const docId = selected.meta?.document_id;
                      const docTitle =
                        docId != null
                          ? facets?.documents.find((d) => d.id === Number(docId))?.title
                          : undefined;
                      const content =
                        typeof selected.meta?.content === "string" && selected.meta.content
                          ? selected.meta.content
                          : selectedHit?.content;
                      const section =
                        typeof selected.meta?.section === "string" && selected.meta.section
                          ? selected.meta.section
                          : selectedHit?.section;
                      const pageIndex =
                        selected.meta?.page_index != null
                          ? Number(selected.meta.page_index)
                          : selectedHit?.page_index;
                      const source =
                        typeof selected.meta?.source === "string"
                          ? selected.meta.source
                          : selectedHit?.source;
                      const tokenCount =
                        selected.meta?.token_count != null
                          ? Number(selected.meta.token_count)
                          : selectedHit?.token_count;
                      return (
                        <>
                          <Link
                            href={`/reader/${docId ?? ""}`}
                            className="mb-1 block break-words text-sm font-medium leading-snug text-slate-800 hover:text-accent"
                          >
                            {docTitle || `文档 #${docId ?? "?"}`}
                          </Link>
                          <div className="mb-2 flex flex-wrap gap-x-1.5 gap-y-1 text-[11px] text-slate-400">
                            {selectedHit ? (
                              <ScoreBar
                                score={selectedHit.score}
                                reranked={selectedHit.reranked}
                                label={selectedHit.reranked ? "精排分数" : "向量相似度"}
                              />
                            ) : (
                              <span className="text-slate-300">未命中 · 无相似度</span>
                            )}
                            {section && <span>{section}</span>}
                            {pageIndex != null && <span>第 {pageIndex + 1} 页</span>}
                            {source && <span>{SOURCE_LABEL[source] ?? source}</span>}
                          </div>
                          {selectedHit && selectedHit.tags.length > 0 && (
                            <div className="mb-2 flex flex-wrap gap-1">
                              {selectedHit.tags.map((t) => (
                                <span
                                  key={t}
                                  className="rounded-full bg-purple-50 px-2 py-0.5 text-[11px] text-purple-700"
                                >
                                  {t}
                                </span>
                              ))}
                            </div>
                          )}
                          {content ? (
                            <p className="break-words whitespace-pre-wrap text-xs leading-relaxed text-slate-600">
                              {content}
                            </p>
                          ) : (
                            <p className="text-xs text-slate-400">该分块未包含正文内容</p>
                          )}
                          <div className="mt-2 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-2 text-[11px] text-slate-400">
                            {tokenCount != null && <span>token {tokenCount}</span>}
                            {selectedHit &&
                              selectedHit.char_start != null &&
                              selectedHit.char_end != null && (
                                <span>
                                  字符 {selectedHit.char_start}–{selectedHit.char_end}
                                </span>
                              )}
                            {selectedHit?.remark && (
                              <span className="min-w-0 truncate">备注：{selectedHit.remark}</span>
                            )}
                          </div>
                        </>
                      );
                    })()}
                  </>
                ) : selected?.type === "document" ? (
                  <>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-indigo-600">文档</span>
                      <button onClick={() => setSelected(null)} className="text-slate-300 hover:text-slate-500">
                        ✕
                      </button>
                    </div>
                    <p className="break-words text-sm font-medium leading-snug text-slate-800">
                      {selectedDocTitle || selected.label}
                    </p>
                    {selected.meta?.document_id != null && (
                      <Link
                        href={`/reader/${selected.meta.document_id}`}
                        className="mt-3 inline-flex w-fit rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                      >
                        打开阅读器 →
                      </Link>
                    )}
                    <button
                      onClick={() => {
                        setBelongingFocus(null);
                        setFocus({
                          type: "document",
                          nodeId: selected.id,
                          label: selectedDocTitle || selected.label,
                        });
                      }}
                      className="mt-2 inline-flex w-fit rounded-lg border border-indigo-200 px-3 py-1.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50"
                    >
                      仅看此文档
                    </button>
                  </>
                ) : selected?.type === "tag" ? (
                  <>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-purple-600">标签</span>
                      <button onClick={() => setSelected(null)} className="text-slate-300 hover:text-slate-500">
                        ✕
                      </button>
                    </div>
                    <p className="text-sm font-medium text-slate-800">#{selected.label}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      点击「检索结果」可使用该标签过滤后再检索
                    </p>
                    <button
                      onClick={() => {
                        setBelongingFocus(null);
                        setFocus({ type: "tag", nodeId: selected.id, label: selected.label });
                      }}
                      className="mt-3 inline-flex w-fit rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                    >
                      以该标签为中心查看
                    </button>
                  </>
                ) : null}
              </div>
            )}
            </div>
          </div>
        ) : results && results.results.length > 0 ? (
          <div className="space-y-3">
            <p className="text-xs text-slate-400">
              检索“{results.query}” · 共 {results.total_scanned} 条目参与计算 · 命中{" "}
              {results.results.length} 条（模型 {results.model}）
            </p>
            {rerankEnabled && results.rerank_note && (
              <p className="rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-600">
                ⚠ {results.rerank_note}
              </p>
            )}
            {results.results.map((h) => (
              <HitCard
                key={h.chunk_id}
                hit={h}
                expanded={expandedIds.has(h.chunk_id)}
                onToggle={() => toggleExpand(h.chunk_id)}
              />
            ))}
          </div>
        ) : results ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 py-10 text-center">
            <div className="text-3xl">🔍</div>
            <p className="text-sm font-medium text-slate-600">未命中任何分块</p>
            <p className="max-w-md text-xs text-slate-400">尝试更换检索词，或放宽过滤条件后重试</p>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 py-10 text-center">
            <div className="text-3xl">🔎</div>
            <p className="text-sm font-medium text-slate-600">输入检索内容开始探索知识库</p>
            <p className="max-w-md text-xs text-slate-400">
              支持语义检索（阿里嵌入模型），可按所属 / 来源 / 文档多维过滤；切换到「图谱」可查看
              文档-分块-标签关系图，检索命中的分块会高亮。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
