"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api, ApiError, BatchDeleteResult, Document, EmbedResult, Library, TransferResult } from "@/lib/api";
import VectorStorePanel from "@/components/library/VectorStorePanel";
import ExplorePanel from "@/components/library/ExplorePanel";

const STATUS_MAP: Record<string, { label: string; cls: string }> = {
  pending: { label: "待解析", cls: "bg-slate-100 text-slate-600" },
  parsing: { label: "解析中", cls: "bg-amber-100 text-amber-700" },
  done: { label: "已解析", cls: "bg-emerald-100 text-emerald-700" },
  failed: { label: "解析失败", cls: "bg-red-100 text-red-700" },
};

function fmtSize(n: number): string {
  if (n > 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n > 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export default function LibraryPage() {
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [docs, setDocs] = useState<Document[]>([]);
  const [total, setTotal] = useState(0);
  const [newLibName, setNewLibName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  // 嵌入相关
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [embedding, setEmbedding] = useState(false);
  const [embedMsg, setEmbedMsg] = useState<{ type: "ok" | "warn" | "error"; text: string } | null>(
    null
  );
  // 批量解析相关
  const [parsingSel, setParsingSel] = useState(false);
  const [parseMsg, setParseMsg] = useState<{ type: "ok" | "warn" | "error"; text: string } | null>(
    null
  );
  const [showVectors, setShowVectors] = useState(false);
  const [tab, setTab] = useState<"documents" | "explore">("documents");
  // 跨库复制/剪切
  const [transferMode, setTransferMode] = useState<"copy" | "move" | null>(null);
  const [transferTarget, setTransferTarget] = useState<number | "">("");
  const [transferring, setTransferring] = useState(false);
  const [transferMsg, setTransferMsg] = useState<string | null>(null);
  // 批量删除
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // 知识库详情（编辑名字/描述、删除库）
  const [detailLib, setDetailLib] = useState<Library | null>(null);
  const [detailName, setDetailName] = useState("");
  const [detailDesc, setDetailDesc] = useState("");
  const [savingDetail, setSavingDetail] = useState(false);
  const [delLibConfirm, setDelLibConfirm] = useState(false);
  // 错误横幅 5s 后自动消失
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(""), 5000);
    return () => window.clearTimeout(t);
  }, [error]);
  // 嵌入失败横幅 5s 后自动消失（成功/警告提示保留，便于查看摘要）
  useEffect(() => {
    if (!embedMsg || embedMsg.type !== "error") return;
    const t = window.setTimeout(() => setEmbedMsg(null), 5000);
    return () => window.clearTimeout(t);
  }, [embedMsg]);
  // 解析失败横幅 5s 后自动消失
  useEffect(() => {
    if (!parseMsg || parseMsg.type !== "error") return;
    const t = window.setTimeout(() => setParseMsg(null), 5000);
    return () => window.clearTimeout(t);
  }, [parseMsg]);

  const loadLibraries = useCallback(async () => {
    try {
      const libs = await api.get<Library[]>("/api/v1/libraries");
      setLibraries(libs);
      setActive((cur) => cur ?? libs[0]?.id ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "加载文献库失败");
    }
  }, []);

  const loadDocs = useCallback(async () => {
    if (active == null) return;
    try {
      const r = await api.get<{ items: Document[]; total: number }>(
        `/api/v1/documents?library_id=${active}`
      );
      setDocs(r.items);
      setTotal(r.total);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "加载文献失败");
    }
  }, [active]);

  // 轮询文档解析状态
  useEffect(() => {
    loadLibraries();
  }, [loadLibraries]);

  useEffect(() => {
    loadDocs();
    const timer = setInterval(loadDocs, 3000);
    return () => clearInterval(timer);
  }, [loadDocs]);

  // 切换文献库时清空勾选
  useEffect(() => {
    setSelected(new Set());
    setEmbedMsg(null);
  }, [active]);

  async function embedSelected() {
    if (active == null || selected.size === 0) return;
    setEmbedding(true);
    setEmbedMsg(null);
    try {
      const r = await api.post<EmbedResult>(`/api/v1/libraries/${active}/embed`, {
        document_ids: [...selected],
      });
      setEmbedMsg({
        type: r.failed > 0 ? "warn" : "ok",
        text:
          `嵌入完成：成功 ${r.embedded}，跳过 ${r.skipped}（已有向量），失败 ${r.failed}，` +
          `共处理 ${r.total} 个待嵌入分块 · 模型 ${r.model}（${r.dimensions} 维）` +
          (r.errors.length > 0 ? `\n${r.errors.slice(0, 5).join("\n")}` : ""),
      });
    } catch (e) {
      setEmbedMsg({
        type: "error",
        text: e instanceof ApiError ? e.message : "嵌入失败，请稍后重试",
      });
    } finally {
      setEmbedding(false);
      await loadDocs();
    }
  }

  const allSelected = docs.length > 0 && docs.every((d) => selected.has(d.id));

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(docs.map((d) => d.id)));
  }

  async function createLibrary() {
    if (!newLibName.trim()) return;
    try {
      await api.post<Library>("/api/v1/libraries", { name: newLibName.trim() });
      setNewLibName("");
      await loadLibraries();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "创建失败");
    }
  }

  async function onUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || active == null) return;
    setUploading(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("library_id", String(active));
      await api.upload<Document>("/api/v1/documents", form);
      // 刷新文档列表与左侧库计数（新上传论文会使当前库 document_count +1）
      await Promise.all([loadDocs(), loadLibraries()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "上传失败");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  // MinerU 单文件上传上限 200MB（与后端 MAX_FILE_SIZE 一致）
  const MINERU_MAX_SIZE = 200 * 1024 * 1024;

  interface BatchParseResult {
    queued: { document_id: number; title: string | null }[];
    skipped: { document_id: number; title: string | null; reason: string }[];
  }

  async function parseSelected() {
    if (active == null || selected.size === 0) return;
    // 解析功能自行过滤：已解析 / 解析中的不提交，超过 MinerU 上限的不提交
    const isParsable = (d: Document) =>
      d.parse_status !== "done" && d.parse_status !== "parsing";
    const targets = docs.filter((d) => selected.has(d.id) && isParsable(d));
    const tooBig = targets.filter((d) => d.size > MINERU_MAX_SIZE);
    const ok = targets.filter((d) => d.size <= MINERU_MAX_SIZE);
    if (ok.length === 0) {
      setParseMsg({
        type: "warn",
        text:
          tooBig.length > 0
            ? `所选 ${tooBig.length} 篇文献均超过 MinerU 单文件 200MB 上限，无法解析`
            : "所选文献均已解析或解析中，无需重新解析",
      });
      return;
    }
    setParsingSel(true);
    setParseMsg(null);
    try {
      const r = await api.post<BatchParseResult>("/api/v1/documents/batch-parse", {
        document_ids: ok.map((d) => d.id),
      });
      const lines = [`已加入解析队列 ${r.queued.length} 篇`];
      if (r.skipped.length > 0) {
        const shown = r.skipped
          .slice(0, 5)
          .map((s) => `${s.title ?? `#${s.document_id}`}（${s.reason}）`)
          .join("、");
        lines.push(`跳过 ${r.skipped.length} 篇：${shown}${r.skipped.length > 5 ? " 等" : ""}`);
      }
      if (tooBig.length > 0) {
        lines.push(`另有 ${tooBig.length} 篇超过 MinerU 200MB 上限未提交`);
      }
      setParseMsg({ type: r.skipped.length > 0 ? "warn" : "ok", text: lines.join("\n") });
    } catch (e) {
      setParseMsg({
        type: "error",
        text: e instanceof ApiError ? e.message : "批量解析提交失败，请稍后重试",
      });
    } finally {
      setParsingSel(false);
      await loadDocs();
    }
  }

  async function doTransfer() {
    if (active == null || transferMode == null || transferTarget === "" || selected.size === 0) return;
    setTransferring(true);
    setTransferMsg(null);
    try {
      const r = await api.post<TransferResult>("/api/v1/documents/transfer", {
        source_library_id: active,
        target_library_id: transferTarget,
        document_ids: [...selected],
        mode: transferMode,
      });
      const skippedTitles = r.skipped.map((s) => s.title).filter(Boolean).slice(0, 5);
      const failedTitles = r.failed.map((f) => f.title).filter(Boolean).slice(0, 5);
      const lines = [
        `复制 ${r.copied.length} 篇，跳过 ${r.skipped.length} 篇（已存在），失败 ${r.failed.length} 篇`,
      ];
      if (r.copied.length > 0 && transferMode === "move") lines.push("剪切模式：源库中的论文已移除");
      if (skippedTitles.length > 0)
        lines.push(`跳过：${skippedTitles.join("、")}${r.skipped.length > 5 ? " 等" : ""}`);
      if (failedTitles.length > 0)
        lines.push(`失败：${failedTitles.join("、")}${r.failed.length > 5 ? " 等" : ""}`);
      setTransferMsg(lines.join("\n"));
    } catch (e) {
      setTransferMsg(`操作失败：${e instanceof ApiError ? e.message : "请稍后重试"}`);
    } finally {
      setTransferring(false);
      setTransferMode(null);
      setTransferTarget("");
      setSelected(new Set());
      // 刷新文档列表与左侧库计数（复制/剪切会改变源库/目标库的 document_count）
      await Promise.all([loadDocs(), loadLibraries()]);
    }
  }

  async function doDelete() {
    if (active == null || selected.size === 0) return;
    setDeleting(true);
    setError("");
    try {
      const r = await api.post<BatchDeleteResult>("/api/v1/documents/batch-delete", {
        document_ids: [...selected],
      });
      if (r.failed.length > 0) {
        const shown = r.failed
          .map((f) => f.title ?? `#${f.document_id}`)
          .slice(0, 5)
          .join("、");
        setError(
          `删除失败 ${r.failed.length} 篇：${shown}${r.failed.length > 5 ? " 等" : ""}${
            r.failed[0]?.error ? `（${r.failed[0].error}）` : ""
          }`,
        );
      }
      setConfirmDelete(false);
      setSelected(new Set());
      await Promise.all([loadDocs(), loadLibraries()]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "删除失败，请稍后重试");
    } finally {
      setDeleting(false);
    }
  }

  function openLibDetail(lib: Library) {
    setDetailLib(lib);
    setDetailName(lib.name);
    setDetailDesc(lib.description ?? "");
    setDelLibConfirm(false);
  }

  async function saveLibDetail() {
    if (detailLib == null || detailName.trim() === "") return;
    setSavingDetail(true);
    setError("");
    try {
      await api.patch<Library>(`/api/v1/libraries/${detailLib.id}`, {
        name: detailName.trim(),
        description: detailDesc.trim() === "" ? null : detailDesc.trim(),
      });
      setDetailLib(null);
      await Promise.all([loadDocs(), loadLibraries()]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "保存失败，请稍后重试");
    } finally {
      setSavingDetail(false);
    }
  }

  async function deleteLib() {
    if (detailLib == null) return;
    setSavingDetail(true);
    setError("");
    try {
      await api.del(`/api/v1/libraries/${detailLib.id}`);
      const deletedId = detailLib.id;
      setDetailLib(null);
      if (active === deletedId) {
        setActive(null); // 删除的是当前库：强制重新选择
        setSelected(new Set());
      }
      await loadLibraries();
      await loadDocs();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "删除知识库失败，请稍后重试");
      setDelLibConfirm(false);
    } finally {
      setSavingDetail(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 gap-6">
      {/* 左侧：知识库列表 */}
      <aside className="flex h-full w-64 shrink-0 flex-col rounded-xl bg-white p-4 shadow-sm">
        <h2 className="mb-3 shrink-0 text-sm font-semibold text-slate-500">知识库</h2>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {libraries.map((lib) => (
            <div
              key={lib.id}
              className={`group flex items-center rounded-lg px-3 py-2 text-sm transition ${
                active === lib.id
                  ? "bg-indigo-50 font-medium text-accent"
                  : "text-slate-700 hover:bg-slate-50"
              }`}
            >
              <button
                onClick={() => setActive(lib.id)}
                className="min-w-0 flex-1 truncate text-left"
                title={lib.description || lib.name}
              >
                {lib.name}
                <span className="ml-1.5 text-xs text-slate-400">{lib.document_count}</span>
              </button>
              <button
                onClick={() => openLibDetail(lib)}
                title="库详情（改名 / 描述 / 删除）"
                className="ml-1 shrink-0 rounded px-1 text-xs text-slate-300 opacity-0 transition group-hover:opacity-100 hover:bg-slate-100 hover:text-accent"
              >
                ⓘ
              </button>
            </div>
          ))}
        </div>
        <div className="mt-4 flex shrink-0 gap-2 border-t pt-4">
          <input
            value={newLibName}
            onChange={(e) => setNewLibName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && createLibrary()}
            placeholder="新建知识库…"
            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm focus:border-accent focus:outline-none"
          />
          <button
            onClick={createLibrary}
            className="shrink-0 rounded-lg bg-accent px-3 text-sm text-white hover:bg-accent-hover"
          >
            新建
          </button>
        </div>
      </aside>

      {/* 右侧：tab 切换（文献 / 知识库探索） */}
      <section className="flex min-h-0 flex-1 flex-col gap-4">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl bg-white px-4 py-3 shadow-sm">
          <div className="flex min-w-0 items-center gap-4">
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold">
                {libraries.find((l) => l.id === active)?.name ?? "知识库"}
              </h1>
              <p className="text-xs text-slate-400">共 {total} 篇文献</p>
            </div>
            <div className="flex shrink-0 rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
              <button
                onClick={() => setTab("documents")}
                className={`rounded-md px-3 py-1.5 transition ${
                  tab === "documents"
                    ? "bg-white font-semibold text-accent shadow-sm"
                    : "text-slate-500 hover:text-slate-700"
                }`}
              >
                文献
              </button>
              <button
                onClick={() => setTab("explore")}
                disabled={active == null}
                className={`rounded-md px-3 py-1.5 transition disabled:opacity-40 ${
                  tab === "explore"
                    ? "bg-white font-semibold text-accent shadow-sm"
                    : "text-slate-500 hover:text-slate-700"
                }`}
              >
                知识库探索
              </button>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={parseSelected}
              disabled={active == null || selected.size === 0 || parsingSel}
              className="rounded-lg border border-indigo-200 px-4 py-2 text-sm text-accent transition hover:bg-indigo-50 disabled:opacity-50"
              title="批量解析所选文献：已解析 / 解析中的不可选，超过 MinerU 单文件 200MB 上限自动跳过"
            >
              {parsingSel ? "提交中…" : `解析所选${selected.size > 0 ? ` (${selected.size})` : ""}`}
            </button>
            <button
              onClick={embedSelected}
              disabled={active == null || selected.size === 0 || embedding}
              className="rounded-lg bg-accent px-4 py-2 text-sm text-white transition hover:bg-accent-hover disabled:opacity-50"
            >
              {embedding ? "嵌入中…" : `嵌入所选${selected.size > 0 ? ` (${selected.size})` : ""}`}
            </button>
            <button
              onClick={() => setShowVectors(true)}
              disabled={active == null}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
            >
              向量库
            </button>
            <button
              onClick={() => {
                setTransferMsg(null);
                setTransferTarget("");
                setTransferMode("copy");
              }}
              disabled={active == null || selected.size === 0 || transferring}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
              title="将所选论文（含分片、向量、标签等）复制到另一个库，已存在则跳过"
            >
              复制到…
            </button>
            <button
              onClick={() => {
                setTransferMsg(null);
                setTransferTarget("");
                setTransferMode("move");
              }}
              disabled={active == null || selected.size === 0 || transferring}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
              title="将所选论文移动到另一个库（源库中移除），已存在则跳过"
            >
              剪切到…
            </button>
            <button
              onClick={() => setConfirmDelete(true)}
              disabled={active == null || selected.size === 0 || deleting || transferring}
              className="rounded-lg border border-red-200 px-4 py-2 text-sm text-red-600 transition hover:bg-red-50 disabled:opacity-50"
              title="删除所选论文的完整信息（元信息、文件、分片、向量、标签、标注、笔记），不可恢复"
            >
              删除所选{selected.size > 0 ? ` (${selected.size})` : ""}
            </button>
            <button
              onClick={() => fileRef.current?.click()}
              disabled={active == null || uploading}
              className="rounded-lg bg-accent px-4 py-2 text-sm text-white transition hover:bg-accent-hover disabled:opacity-50"
            >
              {uploading ? "上传中…" : "上传 PDF"}
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.docx,.doc,.md,.txt,.pptx,.xlsx"
            className="hidden"
            onChange={onUpload}
          />
        </div>

        {error && (
          <div className="rounded-lg bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>
        )}

        {embedMsg && (
          <div
            className={`whitespace-pre-line rounded-lg px-4 py-2 text-sm ${
              embedMsg.type === "ok"
                ? "bg-emerald-50 text-emerald-700"
                : embedMsg.type === "warn"
                  ? "bg-amber-50 text-amber-700"
                  : "bg-red-50 text-red-700"
            }`}
          >
            {embedMsg.text}
          </div>
        )}

        {parseMsg && (
          <div
            className={`whitespace-pre-line rounded-lg px-4 py-2 text-sm ${
              parseMsg.type === "ok"
                ? "bg-emerald-50 text-emerald-700"
                : parseMsg.type === "warn"
                  ? "bg-amber-50 text-amber-700"
                  : "bg-red-50 text-red-700"
            }`}
          >
            {parseMsg.text}
          </div>
        )}

        {tab === "documents" ? (
          <div className="flex min-h-0 flex-1 flex-col rounded-xl bg-white p-6 shadow-sm">
            <div className="min-h-0 flex-1 overflow-auto">
              {docs.length === 0 ? (
                <div className="flex h-full items-center justify-center text-sm text-slate-400">
                  暂无文献，点击右上角上传 PDF
                </div>
              ) : (
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b text-xs text-slate-400">
                      <th className="w-8 pb-2 pr-2">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          onChange={toggleAll}
                          className="accent-accent"
                        />
                      </th>
                      <th className="pb-2 pr-4">标题</th>
                      <th className="max-w-40 pb-2 pr-4">期刊</th>
                      <th className="w-16 pb-2 pr-4">年份</th>
                      <th className="pb-2 pr-4">大小</th>
                      <th className="w-20 pb-2 pr-4">状态</th>
                      <th className="pb-2 pr-4">分块</th>
                      <th className="pb-2 pr-4">上传时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {docs.map((d) => {
                      const st = STATUS_MAP[d.parse_status] ?? STATUS_MAP.pending;
                      const checked = selected.has(d.id);
                      return (
                        <tr
                          key={d.id}
                          className={`border-b border-slate-100 hover:bg-slate-50 ${
                            checked ? "bg-indigo-50/50" : ""
                          }`}
                        >
                          <td className="py-2.5 pr-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelected((s) => {
                                  const n = new Set(s);
                                  if (n.has(d.id)) n.delete(d.id);
                                  else n.add(d.id);
                                  return n;
                                })
                              }
                              className="accent-accent"
                            />
                          </td>
                          <td className="py-2.5 pr-4">
                            <Link href={`/reader/${d.id}`} className="text-slate-800 hover:text-accent">
                              {d.title || d.filename}
                            </Link>
                            <div className="text-xs text-slate-400">{d.filename}</div>
                          </td>
                          <td className="max-w-40 truncate py-2.5 pr-4 text-slate-500" title={d.journal ?? ""}>
                            {d.journal || "—"}
                          </td>
                          <td className="py-2.5 pr-4 text-slate-500">{d.year ?? "—"}</td>
                          <td className="py-2.5 pr-4 text-slate-500">{fmtSize(d.size)}</td>
                          <td className="py-2.5 pr-4">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs ${st.cls}`}
                              title={
                                d.parse_status === "failed" && d.parse_error
                                  ? d.parse_error
                                  : undefined
                              }
                            >
                              {d.parse_status === "parsing" && d.parse_progress != null
                                ? `${st.label} ${Math.round(d.parse_progress)}%`
                                : st.label}
                            </span>
                          </td>
                          <td className="py-2.5 pr-4">
                            <div className="whitespace-nowrap text-xs">
                              <span className="text-slate-400">草稿 {d.chunk_draft_count}</span>
                              {" · "}
                              <span className="text-amber-600">待嵌入 {d.chunk_to_embed_count}</span>
                              {" · "}
                              <span className="text-emerald-600">已入库 {d.chunk_stored_count}</span>
                            </div>
                          </td>
                          <td className="py-2.5 pr-4 text-slate-500">
                            {new Date(d.created_at).toLocaleString()}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : (
          active != null && (
            <div className="flex min-h-0 flex-1 flex-col">
              <ExplorePanel
                libraryId={active}
                libraryName={libraries.find((l) => l.id === active)?.name ?? ""}
              />
            </div>
          )
        )}
      </section>

      {showVectors && active != null && (
        <VectorStorePanel
          libraryId={active}
          libraryName={libraries.find((l) => l.id === active)?.name ?? ""}
          onClose={() => setShowVectors(false)}
          onChanged={() => loadDocs()}
        />
      )}

      {/* 跨库复制/剪切弹窗 */}
      {transferMode != null && active != null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-800">
              {transferMode === "copy" ? "复制到另一个库" : "剪切到另一个库"}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              将所选 {selected.size} 篇论文的完整信息（元信息、文件、分片、嵌入向量、标签、批注）{" "}
              {transferMode === "copy" ? "复制" : "移动"}到目标库；
              目标库中已存在相同论文（DOI 或标题相同）将自动跳过。
            </p>
            <div className="mt-4">
              <label className="mb-1 block text-sm font-medium text-slate-600">目标库</label>
              <select
                value={transferTarget}
                onChange={(e) => setTransferTarget(e.target.value === "" ? "" : Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-accent"
              >
                <option value="">选择目标库…</option>
                {libraries
                  .filter((l) => l.id !== active)
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
              </select>
            </div>
            {transferMsg && (
              <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
                {transferMsg}
              </pre>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setTransferMode(null)}
                disabled={transferring}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                取消
              </button>
              <button
                onClick={doTransfer}
                disabled={transferring || transferTarget === ""}
                className="rounded-lg bg-accent px-4 py-2 text-sm text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {transferring
                  ? "处理中…"
                  : transferMode === "copy"
                    ? "确认复制"
                    : "确认剪切"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 批量删除确认弹窗 */}
      {confirmDelete && active != null && selected.size > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-800">确认删除所选论文？</h2>
            <p className="mt-1 text-sm text-slate-500">
              将永久删除所选 <span className="font-semibold text-red-600">{selected.size}</span>{" "}
              篇论文的完整信息：元信息、原始文件与解析产物、分块、嵌入向量、标签、标注与笔记。
              此操作不可恢复。
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                取消
              </button>
              <button
                onClick={doDelete}
                disabled={deleting}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm text-white hover:bg-red-700 disabled:opacity-50"
              >
                {deleting ? "删除中…" : "确认删除"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 知识库详情弹窗：改名 / 描述 / 删除库 */}
      {detailLib != null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-800">知识库详情</h2>
            <div className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">名称</label>
                <input
                  value={detailName}
                  onChange={(e) => setDetailName(e.target.value)}
                  placeholder="知识库名称"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">描述</label>
                <textarea
                  value={detailDesc}
                  onChange={(e) => setDetailDesc(e.target.value)}
                  rows={3}
                  placeholder="一句话描述该知识库的内容…"
                  className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-accent focus:outline-none"
                />
              </div>
              <p className="text-xs text-slate-400">
                共 <span className="font-semibold">{detailLib.document_count}</span> 篇论文 ·
                创建于{" "}
                {new Date(detailLib.created_at).toLocaleDateString()}
              </p>
            </div>
            <div className="mt-5 flex items-center justify-between gap-2">
              <button
                onClick={() => {
                  if (delLibConfirm) {
                    deleteLib();
                  } else {
                    setDelLibConfirm(true);
                  }
                }}
                disabled={savingDetail}
                className={`rounded-lg border px-3 py-2 text-sm transition disabled:opacity-50 ${
                  delLibConfirm
                    ? "border-red-600 bg-red-600 text-white hover:bg-red-700"
                    : "border-red-200 text-red-600 hover:bg-red-50"
                }`}
              >
                {delLibConfirm ? "再次点击确认删除该库" : "删除此库"}
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setDetailLib(null)}
                  disabled={savingDetail}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  onClick={saveLibDetail}
                  disabled={savingDetail || detailName.trim() === ""}
                  className="rounded-lg bg-accent px-4 py-2 text-sm text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {savingDetail ? "保存中…" : "保存"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
