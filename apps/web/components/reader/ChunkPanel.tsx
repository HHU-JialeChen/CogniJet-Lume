"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Chunk, ChunkStatus, ChunkUpdate, Document, SubdivideResult, api } from "@/lib/api";
import MarkdownView from "./MarkdownView";

interface ChunkPanelProps {
  documentId: number;
  refreshKey: number; // 外部（PDF / 解析结果圈选）创建分块后 +1 触发重载
  onError?: (msg: string) => void;
  /** 论文 → 块：定位到 PDF 对应页 */
  onLocatePage?: (pageIndex: number) => void;
  /** 分块总数变化时通知父组件（用于 tab 标题数量标记） */
  onCountChange?: (count: number) => void;
}

const SOURCE_LABEL: Record<Chunk["source"], string> = {
  auto: "自动",
  manual: "手动",
  sub: "子块",
};
const STATUS_LABEL: Record<Chunk["status"], string> = {
  draft: "草稿",
  to_embed: "待嵌入",
  stored: "已入库",
  excluded: "已排除",
};
const STATUS_CLS: Record<Chunk["status"], string> = {
  draft: "bg-amber-50 text-amber-600",
  to_embed: "bg-sky-50 text-sky-600",
  stored: "bg-emerald-50 text-emerald-600",
  excluded: "bg-slate-100 text-slate-400",
};
/** 状态流转选项：草稿 → 待嵌入 → 已入库（排除为兼容旧数据） */
const STATUS_OPTIONS: { value: ChunkStatus; label: string }[] = [
  { value: "draft", label: "草稿" },
  { value: "to_embed", label: "待嵌入" },
  { value: "stored", label: "已入库" },
  { value: "excluded", label: "已排除" },
];

interface EditDraft {
  id: number;
  text: string;
  section: string;
  remark: string;
}

export default function ChunkPanel({
  documentId,
  refreshKey,
  onError,
  onLocatePage,
  onCountChange,
}: ChunkPanelProps) {
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const [doc, setDoc] = useState<Document | null>(null);
  // 当前用户已有「所属」值（用于所属输入自动补全）
  const [sectionOptions, setSectionOptions] = useState<string[]>([]);
  const [autoLoading, setAutoLoading] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newDraft, setNewDraft] = useState("");
  const [newSection, setNewSection] = useState("");
  const [newRemark, setNewRemark] = useState("");
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<EditDraft | null>(null);
  const [searchQ, setSearchQ] = useState("");
  const [searchList, setSearchList] = useState<Chunk[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  // 二次分块（细分）：展开参数表单
  const [subOpen, setSubOpen] = useState<{ id: number; chunk_size: number; overlap: number } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // 每个母块的子块数量（用于展示「已拆 N 块」与禁止重复细分）
  const childCounts = useMemo(() => {
    const m: Record<number, number> = {};
    chunks.forEach((c) => {
      if (c.parent_id != null) m[c.parent_id] = (m[c.parent_id] ?? 0) + 1;
    });
    return m;
  }, [chunks]);
  // 子块 → 母块序号（展示「母块 #seq」）
  const parentSeq = useMemo(() => {
    const m: Record<number, number> = {};
    chunks.forEach((c) => {
      m[c.id] = c.seq;
    });
    return m;
  }, [chunks]);

  // 草稿分块数（顶部统计 + 快速定位）
  const draftCount = useMemo(() => chunks.filter((c) => c.status === "draft").length, [chunks]);

  // 定位到第一个草稿分块：若处于搜索态先清搜索，再滚动到该块
  const locateDraft = () => {
    const first = chunks.find((c) => c.status === "draft");
    if (!first) return;
    if (searching) clearSearch();
    window.setTimeout(() => {
      document
        .getElementById(`chunk-${first.id}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 50);
  };

  const report = (e: unknown) => {
    const msg = e instanceof Error ? e.message : "操作失败";
    onError?.(msg);
  };

  const load = useCallback(async () => {
    try {
      const list = await api.get<Chunk[]>(`/api/v1/documents/${documentId}/chunks`);
      setChunks(list);
      onCountChange?.(list.length);
    } catch (e) {
      report(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, refreshKey]);

  // 所属自动补全：加载当前用户已有的 section 值（按使用次数排序）
  useEffect(() => {
    api
      .get<{ name: string; count: number }[]>("/api/v1/chunks/sections")
      .then((list) => setSectionOptions(list.map((s) => s.name)))
      .catch(() => {});
  }, [refreshKey]);

  // 所属文档信息（块 → 论文：展示文档标题并可跳转）
  useEffect(() => {
    api
      .get<Document>(`/api/v1/documents/${documentId}`)
      .then(setDoc)
      .catch(() => {});
  }, [documentId]);

  // ---------- 自动分块（按章节） ----------
  async function autoChunk() {
    if (!window.confirm("自动分块将按章节重建全部「自动」分块，手动分块保留。继续？")) return;
    setAutoLoading(true);
    try {
      const list = await api.post<Chunk[]>(`/api/v1/documents/${documentId}/chunks/auto`);
      setChunks(list);
      onCountChange?.(list.length);
    } catch (e) {
      report(e);
    } finally {
      setAutoLoading(false);
    }
  }

  // ---------- 搜索（内容 / 所属 / 备注） ----------
  async function doSearch() {
    const q = searchQ.trim();
    if (!q) {
      setSearching(false);
      return;
    }
    setSearchLoading(true);
    try {
      const list = await api.get<Chunk[]>(
        `/api/v1/chunks/search?q=${encodeURIComponent(q)}&doc_id=${documentId}`
      );
      setSearchList(list);
      setSearching(true);
    } catch (e) {
      report(e);
    } finally {
      setSearchLoading(false);
    }
  }

  function clearSearch() {
    setSearching(false);
    setSearchQ("");
  }

  // ---------- 新增 / 编辑 / 删除 ----------
  async function addChunk() {
    const content = newDraft.trim();
    if (!content) return;
    setSaving(true);
    try {
      const chunk = await api.post<Chunk>(`/api/v1/documents/${documentId}/chunks`, {
        content,
        source: "manual",
        section: newSection.trim() || undefined,
        remark: newRemark.trim() || undefined,
      });
      setChunks((list) => [...list, chunk]);
      onCountChange?.(chunks.length + 1);
      setNewOpen(false);
      setNewDraft("");
      setNewSection("");
      setNewRemark("");
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    const content = editing.text.trim();
    if (!content) return;
    try {
      const patch: ChunkUpdate = { content };
      patch.section = editing.section.trim() || null;
      patch.remark = editing.remark.trim() || null;
      const updated = await api.patch<Chunk>(`/api/v1/chunks/${editing.id}`, patch);
      setChunks((list) => list.map((c) => (c.id === updated.id ? updated : c)));
      if (searching) {
        setSearchList((list) => list.map((c) => (c.id === updated.id ? updated : c)));
      }
      setEditing(null);
    } catch (e) {
      report(e);
    }
  }

  // ---------- 状态流转（草稿 → 待嵌入 → 待入库 → 已入库） ----------
  const [statusUpdating, setStatusUpdating] = useState<number | null>(null);

  async function changeStatus(chunk: Chunk, status: ChunkStatus) {
    if (status === chunk.status || statusUpdating != null) return;
    setStatusUpdating(chunk.id);
    try {
      const updated = await api.patch<Chunk>(`/api/v1/chunks/${chunk.id}`, { status });
      setChunks((list) => list.map((c) => (c.id === updated.id ? updated : c)));
      if (searching) {
        setSearchList((list) => list.map((c) => (c.id === updated.id ? updated : c)));
      }
    } catch (e) {
      report(e);
    } finally {
      setStatusUpdating(null);
    }
  }

  // 二次分块：对母块递归字符切分（按段落/句子），子块继承母块属性并记录母子关系
  async function subdivide(chunk: Chunk) {
    if (!subOpen || subOpen.id !== chunk.id) return;
    // 防御校验：输入框被清空时 Number("")=0，会超出后端 512-800 / 32-120 的范围导致 422
    const cs = Number(subOpen.chunk_size);
    const ov = Number(subOpen.overlap);
    if (!Number.isInteger(cs) || cs < 512 || cs > 800) {
      onError?.("块大小需为 512-800 的整数（tokens）");
      return;
    }
    if (!Number.isInteger(ov) || ov < 32 || ov > 120) {
      onError?.("重叠需为 32-120 的整数（tokens）");
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post<SubdivideResult>(
        `/api/v1/documents/${documentId}/chunks/${chunk.id}/subdivide`,
        { chunk_size: cs, overlap: ov }
      );
      setSubOpen(null);
      await load();
      if (res.children.length === 0) {
        onError?.("该块长度未超过阈值，无需拆分");
      } else {
        onError?.(`已拆分为 ${res.children.length} 个子块（母块自动排除）`);
      }
    } catch (e) {
      report(e);
    } finally {
      setSubmitting(false);
    }
  }

  async function removeChunk(chunk: Chunk) {
    if (!window.confirm(`删除第 ${chunk.seq} 块（${SOURCE_LABEL[chunk.source]}）？`)) return;
    try {
      await api.del(`/api/v1/chunks/${chunk.id}`);
      setChunks((list) => list.filter((c) => c.id !== chunk.id));
      onCountChange?.(Math.max(0, chunks.length - 1));
      if (searching) {
        setSearchList((list) => list.filter((c) => c.id !== chunk.id));
      }
    } catch (e) {
      report(e);
    }
  }

  const displayList = searching ? searchList : chunks;

  // 树形分组：子块紧跟母块展示；孤儿子块（母块不在当前列表，如搜索仅命中子块）兜底显示在末尾
  const { roots, childrenMap, orphans } = useMemo(() => {
    const roots: Chunk[] = [];
    const childrenMap: Record<number, Chunk[]> = {};
    displayList.forEach((c) => {
      if (c.parent_id == null) roots.push(c);
      else (childrenMap[c.parent_id] ??= []).push(c);
    });
    Object.values(childrenMap).forEach((list) => list.sort((a, b) => a.seq - b.seq));
    const rootIds = new Set(roots.map((r) => r.id));
    const orphans = displayList.filter((c) => c.parent_id != null && !rootIds.has(c.parent_id));
    return { roots, childrenMap, orphans };
  }, [displayList]);

  // 单个分块行：indent=true 时作为子块缩进展示（挂在母块下面）
  const renderChunkRow = (c: Chunk, indent: boolean) => (
    <div
      key={c.id}
      id={`chunk-${c.id}`}
      className={`group py-2.5 ${
        indent ? "ml-5 border-l-2 border-dashed border-slate-200 pl-2" : ""
      }`}
    >
      <div className="mb-1 flex flex-wrap items-center gap-1.5">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-50 text-[10px] font-bold text-accent">
          {c.seq}
        </span>
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
          {SOURCE_LABEL[c.source]}
        </span>
        {indent && c.parent_id != null && parentSeq[c.parent_id] != null && (
          <span
            title={`继承自母块 #${parentSeq[c.parent_id]}`}
            className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-400"
          >
            母块 #{parentSeq[c.parent_id]}
          </span>
        )}
        <select
          value={c.status}
          onChange={(e) => changeStatus(c, e.target.value as ChunkStatus)}
          disabled={statusUpdating === c.id}
          title={`状态：${STATUS_LABEL[c.status]}。可切换：草稿 → 待嵌入 → 已入库`}
          className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] outline-none disabled:opacity-50 ${
            STATUS_CLS[c.status]
          }`}
        >
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {c.section && (
          <span
            title={c.section}
            className="max-w-40 truncate rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700"
          >
            所属：{c.section}
          </span>
        )}
        {(childCounts[c.id] ?? 0) > 0 && (
          <span className="rounded bg-purple-50 px-1.5 py-0.5 text-[10px] font-medium text-purple-600">
            已拆 {childCounts[c.id]} 块
          </span>
        )}
        {c.page_index != null && (
          <button
            onClick={() => onLocatePage?.(c.page_index!)}
            title="定位到 PDF 对应页"
            className="text-[10px] text-slate-400 hover:text-accent"
          >
            P{c.page_index + 1}
          </button>
        )}
        <span className="text-[10px] text-slate-300">~{c.token_count}tok</span>
        <div className="ml-auto flex gap-1 opacity-0 transition group-hover:opacity-100">
          {c.parent_id == null && (childCounts[c.id] ?? 0) === 0 && (
            <button
              onClick={() => setSubOpen({ id: c.id, chunk_size: 512, overlap: 50 })}
              className="text-[10px] text-slate-400 hover:text-purple-600"
              title="二次细粒度分块：在该块内部按段落/句子递归切分（块大小 512-800 tokens，重叠 32-120 tokens，默认 512 / 50）"
            >
              细分
            </button>
          )}
          <button
            onClick={() =>
              setEditing({
                id: c.id,
                text: c.content,
                section: c.section ?? "",
                remark: c.remark ?? "",
              })
            }
            className="text-[10px] text-slate-400 hover:text-accent"
          >
            编辑
          </button>
          <button
            onClick={() => removeChunk(c)}
            className="text-[10px] text-slate-400 hover:text-red-500"
          >
            删除
          </button>
        </div>
      </div>
      {editing?.id === c.id ? (
        <div className="space-y-1.5">
          <textarea
            autoFocus
            value={editing.text}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            className="h-24 w-full resize-none rounded-lg border p-2 text-xs leading-relaxed focus:border-accent focus:outline-none"
          />
          <input
            value={editing.section}
            onChange={(e) => setEditing({ ...editing, section: e.target.value })}
            placeholder="所属：填写该块所属的段落标题等（可选）"
            list="chunk-section-options"
            className="w-full rounded-lg border px-2 py-1 text-xs focus:border-accent focus:outline-none"
          />
          <textarea
            value={editing.remark}
            onChange={(e) => setEditing({ ...editing, remark: e.target.value })}
            placeholder="备注：描述该块的主要信息（可选）"
            className="h-14 w-full resize-none rounded-lg border p-2 text-xs focus:border-accent focus:outline-none"
          />
          <div className="flex justify-end gap-1.5">
            <button
              onClick={() => setEditing(null)}
              className="rounded px-2 py-0.5 text-[10px] text-slate-400 hover:bg-slate-100"
            >
              取消
            </button>
            <button
              onClick={saveEdit}
              className="rounded bg-accent px-2.5 py-0.5 text-[10px] font-medium text-white"
            >
              保存
            </button>
          </div>
        </div>
      ) : (
        <div>
          <div className="cursor-pointer rounded-lg p-1.5 text-xs leading-relaxed text-slate-600 hover:bg-slate-50">
            <MarkdownView
              md={c.content}
              className="max-h-36 overflow-hidden [&_h1]:mt-1 [&_h2]:mt-1 [&_h3]:mt-1 [&_h4]:mt-1 [&_p]:my-1"
            />
          </div>
          {c.remark && (
            <div className="mt-1 rounded bg-slate-50 px-2 py-1 text-[11px] italic text-slate-500">
              备注：{c.remark}
            </div>
          )}
        </div>
      )}
      {subOpen?.id === c.id && (
        <div className="mt-2 space-y-1.5 rounded-lg border border-purple-200 bg-purple-50/40 p-2">
          <div className="text-[10px] leading-relaxed text-purple-700">
            二次细粒度分块：在该块内部按段落 / 句子递归切分；每个子块头部追加所属等上下文元信息，
            并继承母块属性与标签。拆分后母块自动排除，子块默认待嵌入。
            默认块大小 512 tokens、重叠 50 tokens。
          </div>
          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-1 text-[10px] text-slate-500">
              块大小
              <input
                type="number"
                min={512}
                max={800}
                value={subOpen.chunk_size}
                onChange={(e) => setSubOpen({ ...subOpen, chunk_size: Number(e.target.value) })}
                className="w-20 rounded border px-1.5 py-0.5 text-[11px] outline-none"
              />
              tok
            </label>
            <label className="flex items-center gap-1 text-[10px] text-slate-500">
              重叠
              <input
                type="number"
                min={32}
                max={120}
                value={subOpen.overlap}
                onChange={(e) => setSubOpen({ ...subOpen, overlap: Number(e.target.value) })}
                className="w-16 rounded border px-1.5 py-0.5 text-[11px] outline-none"
              />
              tok
            </label>
          </div>
          <div className="flex justify-end gap-1.5">
            <button
              onClick={() => setSubOpen(null)}
              className="rounded px-2 py-0.5 text-[10px] text-slate-400 hover:bg-slate-100"
            >
              取消
            </button>
            <button
              onClick={() => subdivide(c)}
              disabled={submitting}
              className="rounded bg-purple-600 px-2.5 py-0.5 text-[10px] font-medium text-white disabled:opacity-50"
            >
              {submitting ? "拆分中…" : "开始拆分"}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full flex-col">
      {/* 操作区：自动分块 + 新增 */}
      <div className="flex items-center gap-1.5 border-b px-2 py-1.5">
        <button
          onClick={autoChunk}
          disabled={autoLoading}
          title="按解析结果的章节标题自动分块"
          className="rounded-md border border-accent px-2.5 py-1 text-xs font-medium text-accent hover:bg-indigo-50 disabled:opacity-50"
        >
          {autoLoading ? "分块中…" : "自动分块"}
        </button>
        <button
          onClick={() => setNewOpen((v) => !v)}
          className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
        >
          + 新增
        </button>
        <button
          onClick={locateDraft}
          disabled={draftCount === 0}
          title={draftCount > 0 ? `定位到第一个草稿分块（共 ${draftCount} 个）` : "暂无草稿分块"}
          className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-600 hover:bg-amber-100 disabled:cursor-default disabled:opacity-40"
        >
          草稿 {draftCount}
        </button>
        <span className="ml-auto text-[10px] text-slate-400">
          {searching ? `搜索 ${searchList.length} 条` : `${chunks.length} 块`}
        </span>
      </div>

      {/* 搜索（内容 / 所属 / 备注） */}
      <div className="flex items-center gap-1.5 border-b px-2 py-1.5">
        <input
          value={searchQ}
          onChange={(e) => setSearchQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") doSearch();
          }}
          placeholder="搜索分块（内容 / 所属 / 备注）…"
          className="min-w-0 flex-1 rounded-md border px-2 py-1 text-xs focus:border-accent focus:outline-none"
        />
        <button
          onClick={doSearch}
          disabled={searchLoading}
          className="shrink-0 rounded-md bg-slate-100 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-200 disabled:opacity-50"
        >
          {searchLoading ? "…" : "搜索"}
        </button>
        {searching && (
          <button
            onClick={clearSearch}
            title="清除搜索，恢复全部"
            className="shrink-0 rounded-md px-2 py-1 text-xs text-slate-400 hover:bg-slate-100 hover:text-red-500"
          >
            ✕
          </button>
        )}
      </div>

      {/* 所属文档（块 → 论文） */}
      <div className="flex items-center gap-1.5 border-b bg-slate-50/60 px-2 py-1.5 text-[10px] text-slate-500">
        <span className="shrink-0 text-slate-400">所属文档</span>
        <Link
          href={`/reader/${documentId}`}
          title="在阅读器中打开该论文"
          className="truncate font-medium text-accent hover:underline"
        >
          {doc?.title || `文档 #${documentId}`}
        </Link>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <div className="divide-y px-2">
          {displayList.length === 0 && (
            <div className="px-2 py-10 text-center text-xs text-slate-400">
              {searching ? "未找到匹配的分块。" : "暂无分块。"}
              <br />
              点击「自动分块」按章节切分；
              <br />
              或在「原文 / 解析结果」视图中圈选文本手动分块。
            </div>
          )}
          {roots.map((c) => (
            <div key={c.id}>
              {renderChunkRow(c, false)}
              {(childrenMap[c.id] ?? []).map((kid) => renderChunkRow(kid, true))}
            </div>
          ))}
          {orphans.map((c) => renderChunkRow(c, true))}
        </div>
      </div>

      {/* 新增分块输入 */}
      {newOpen && (
        <div className="space-y-1.5 border-t p-3">
          <textarea
            autoFocus
            value={newDraft}
            onChange={(e) => setNewDraft(e.target.value)}
            placeholder="输入分块内容…（也可在 PDF / 解析结果中圈选文本创建）"
            className="h-20 w-full resize-none rounded-lg border p-2 text-xs focus:border-accent focus:outline-none"
          />
          <input
            value={newSection}
            onChange={(e) => setNewSection(e.target.value)}
            placeholder="所属：填写该块所属的段落标题等（可选）"
            list="chunk-section-options"
            className="w-full rounded-lg border px-2 py-1 text-xs focus:border-accent focus:outline-none"
          />
          <input
            value={newRemark}
            onChange={(e) => setNewRemark(e.target.value)}
            placeholder="备注：描述该块的主要信息（可选）"
            className="w-full rounded-lg border px-2 py-1 text-xs focus:border-accent focus:outline-none"
          />
          <div className="flex justify-end gap-1.5">
            <button
              onClick={() => {
                setNewOpen(false);
                setNewDraft("");
                setNewSection("");
                setNewRemark("");
              }}
              className="rounded px-2 py-0.5 text-[10px] text-slate-400 hover:bg-slate-100"
            >
              取消
            </button>
            <button
              onClick={addChunk}
              disabled={saving}
              className="rounded bg-accent px-2.5 py-0.5 text-[10px] font-medium text-white disabled:opacity-50"
            >
              保存分块
            </button>
          </div>
        </div>
      )}
      <datalist id="chunk-section-options">
        {sectionOptions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  );
}
