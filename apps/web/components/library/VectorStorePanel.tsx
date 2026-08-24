"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError, VectorStoreInfo } from "@/lib/api";

const PAGE_SIZE = 20;

function fmtVec(v: number[]): string {
  return `[${v.slice(0, 8).map((x) => x.toFixed(4)).join(", ")}${v.length > 8 ? ", …" : ""}]`;
}

function fmtFull(v: number[]): string {
  return `[${v.map((x) => x.toFixed(6)).join(", ")}]`;
}

export default function VectorStorePanel({
  libraryId,
  libraryName,
  onClose,
  onChanged,
}: {
  libraryId: number;
  libraryName: string;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const [store, setStore] = useState<VectorStoreInfo | null>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  // 错误横幅 5s 后自动消失
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(""), 5000);
    return () => window.clearTimeout(t);
  }, [error]);

  const load = useCallback(
    async (nextOffset: number) => {
      setLoading(true);
      setError("");
      try {
        const r = await api.get<VectorStoreInfo>(
          `/api/v1/libraries/${libraryId}/vectors?limit=${PAGE_SIZE}&offset=${nextOffset}`
        );
        setStore(r);
        setOffset(nextOffset);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "加载向量库失败");
      } finally {
        setLoading(false);
      }
    },
    [libraryId]
  );

  useEffect(() => {
    load(0);
  }, [load]);

  async function clearStore() {
    if (!window.confirm("确定清空当前文献库的向量库？相关分块将回退为「待嵌入」状态。")) return;
    setClearing(true);
    try {
      await api.del(`/api/v1/libraries/${libraryId}/vectors`);
      await load(0);
      onChanged?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "清空失败");
    } finally {
      setClearing(false);
    }
  }

  const total = store?.total_entries ?? 0;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);

  return (
    <div className="fixed inset-0 z-50 bg-black/30" onClick={onClose}>
      <div
        className="absolute inset-y-0 right-0 flex w-[780px] max-w-[95vw] flex-col bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-start justify-between border-b px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-800">向量库 · {libraryName}</h2>
            {store && (
              <p className="mt-1 text-xs text-slate-400">
                模型 {store.model} · 维度 {store.dimensions} · 覆盖 {store.document_count} 篇论文 /{" "}
                {store.chunk_count} 个分块 · 内容 {store.total_tokens.toLocaleString()} tokens
                {store.updated_at && <> · 更新于 {new Date(store.updated_at).toLocaleString()}</>}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {total > 0 && (
              <button
                onClick={clearStore}
                disabled={clearing}
                className="rounded-lg border border-red-200 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
              >
                {clearing ? "清空中…" : "清空向量库"}
              </button>
            )}
            <button
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-sm text-slate-500 hover:bg-slate-100"
            >
              ✕
            </button>
          </div>
        </div>

        {error && (
          <div className="mx-5 mt-3 rounded-lg bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>
        )}

        {/* 主体：条目列表 */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading && store === null ? (
            <div className="py-16 text-center text-sm text-slate-400">加载中…</div>
          ) : total === 0 ? (
            <div className="py-16 text-center text-sm text-slate-400">
              当前文献库还没有向量数据。
              <br />
              请先在论文列表中勾选论文，点击「嵌入所选」将「待嵌入」分块写入向量库。
            </div>
          ) : (
            <>
              <div className="space-y-3">
                {store?.entries.map((e) => {
                  const isExp = expanded.has(e.id);
                  return (
                    <div key={e.id} className="rounded-xl border border-slate-200 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-slate-800">
                            {e.document_title || `文档 #${e.document_id}`}
                            <span className="ml-2 text-xs text-slate-400">#{e.id}</span>
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            分块 {e.seq}
                            {e.section && <span> · {e.section}</span>}
                            {e.page_index != null && <span> · 第 {e.page_index + 1} 页</span>}
                            <span> · {e.token_count} tokens</span>
                            <span
                              className={`ml-2 rounded px-1.5 py-0.5 text-[10px] ${
                                e.source === "manual"
                                  ? "bg-indigo-50 text-indigo-600"
                                  : "bg-slate-100 text-slate-500"
                              }`}
                            >
                              {e.source === "manual" ? "手动" : "自动"}
                            </span>
                          </div>
                        </div>
                        <div className="shrink-0 text-right text-xs text-slate-400">
                          向量 {e.dimensions} 维
                        </div>
                      </div>

                      <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-slate-600">
                        {e.content}
                      </p>
                      {e.remark && (
                        <p className="mt-1 line-clamp-1 text-xs text-slate-400">备注：{e.remark}</p>
                      )}

                      <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-xs text-slate-600">
                            {fmtVec(e.vector)}
                          </span>
                          <button
                            onClick={() =>
                              setExpanded((s) => {
                                const n = new Set(s);
                                if (n.has(e.id)) n.delete(e.id);
                                else n.add(e.id);
                                return n;
                              })
                            }
                            className="ml-3 shrink-0 text-xs font-medium text-accent hover:underline"
                          >
                            {isExp ? "收起" : "查看完整向量"}
                          </button>
                        </div>
                        {isExp && (
                          <div className="mt-2 max-h-40 overflow-y-auto rounded border border-slate-200 bg-white p-2 font-mono text-[11px] leading-relaxed text-slate-600">
                            {fmtFull(e.vector)}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 分页 */}
              {total > PAGE_SIZE && (
                <div className="mt-4 flex items-center justify-center gap-3 pb-4 text-xs text-slate-500">
                  <button
                    onClick={() => load(Math.max(0, offset - PAGE_SIZE))}
                    disabled={offset === 0 || loading}
                    className="rounded border px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
                  >
                    上一页
                  </button>
                  <span>
                    {offset + 1}-{pageEnd} / {total}
                  </span>
                  <button
                    onClick={() => load(Math.min(total, offset + PAGE_SIZE))}
                    disabled={pageEnd >= total || loading}
                    className="rounded border px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
                  >
                    下一页
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
