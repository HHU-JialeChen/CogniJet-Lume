"use client";

import { useCallback, useEffect, useState } from "react";
import { Document, api } from "@/lib/api";

interface MetaPanelProps {
  documentId: number;
  refreshKey?: number;
  onError?: (msg: string) => void;
}

/**
 * 复数标签编辑器：每个 tag 独立展示为 chip，可单独删除；
 * 输入框旁带 "+" 按钮（回车亦可），写完一个添加一个，不再用逗号拼接长字符串。
 */
function TagEditor({
  label,
  values,
  onChange,
  placeholder,
}: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState("");

  const add = () => {
    const v = draft.trim();
    if (v && !values.includes(v)) onChange([...values, v]);
    setDraft("");
  };

  return (
    <div className="block">
      <span className="mb-1 block text-[10px] font-medium text-slate-400">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1.5 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/30">
        {values.map((v, i) => (
          <span
            key={`${v}-${i}`}
            className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[11px] text-accent"
          >
            {v}
            <button
              type="button"
              title="删除"
              onClick={() => onChange(values.filter((_, j) => j !== i))}
              className="leading-none text-accent/50 transition hover:text-red-500"
            >
              ×
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={placeholder}
          className="min-w-[110px] flex-1 border-none bg-transparent px-1 py-0.5 text-xs text-slate-700 placeholder:text-slate-300 focus:outline-none"
        />
        <button
          type="button"
          title="添加"
          onClick={add}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-bold text-white transition hover:opacity-85"
        >
          +
        </button>
      </div>
    </div>
  );
}

export default function MetaPanel({ documentId, refreshKey = 0, onError }: MetaPanelProps) {
  const [doc, setDoc] = useState<Document | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [form, setForm] = useState({
    title: "",
    journal: "",
    year: "",
    doi: "",
    url: "",
    cite_key: "",
    abstract: "",
    authors: [] as string[],
    direction: [] as string[],
    dataset: [] as string[],
    tags: [] as string[],
  });

  const load = useCallback(async () => {
    try {
      const d = await api.get<Document>(`/api/v1/documents/${documentId}`);
      setDoc(d);
      setForm({
        title: d.title ?? "",
        journal: d.journal ?? "",
        year: d.year != null ? String(d.year) : "",
        doi: d.doi ?? "",
        url: d.url ?? "",
        cite_key: d.cite_key ?? "",
        abstract: d.abstract ?? "",
        authors: (d.authors ?? []).map((a) => a.name),
        direction: d.direction ?? [],
        dataset: d.dataset ?? [],
        tags: d.tags ?? [],
      });
    } catch (e) {
      onError?.(e instanceof Error ? e.message : "元信息加载失败");
    } finally {
      setLoading(false);
    }
  }, [documentId, onError]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load, refreshKey]);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function save() {
    setSaving(true);
    setSaved(false);
    try {
      const body: Record<string, unknown> = {
        title: form.title.trim() || null,
        journal: form.journal.trim() || null,
        year: form.year.trim() ? Number(form.year.trim()) : null,
        doi: form.doi.trim() || null,
        url: form.url.trim() || null,
        cite_key: form.cite_key.trim() || null,
        abstract: form.abstract.trim() || null,
        // 复数条目：逐条独立提交，后端按字典表 get-or-create，可单 tag 检索
        authors: form.authors.map((name) => ({ name })),
        direction: form.direction,
        dataset: form.dataset,
        tags: form.tags,
      };
      const updated = await api.patch<Document>(`/api/v1/documents/${documentId}`, body);
      setDoc(updated);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  const inputCls =
    "w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 " +
    "focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30";

  if (loading) {
    return <div className="px-4 py-10 text-center text-xs text-slate-400">元信息加载中…</div>;
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-auto px-3 py-3">
        {/* 状态徽标 */}
        <div className="mb-3 flex flex-wrap gap-1.5">
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500">
            解析 {doc?.parse_status}
          </span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500">
            分块 {doc?.chunk_count ?? 0}
          </span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500">
            知识库 {doc?.kb_status}
          </span>
        </div>

        {/* 标量字段：单值短文本 */}
        <div className="grid grid-cols-2 gap-x-2.5 gap-y-2.5">
          <label className="col-span-2 block">
            <span className="mb-1 block text-[10px] font-medium text-slate-400">标题</span>
            <input
              value={form.title}
              onChange={(e) => set("title", e.target.value)}
              placeholder="论文标题"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium text-slate-400">期刊</span>
            <input
              value={form.journal}
              onChange={(e) => set("journal", e.target.value)}
              placeholder="期刊名 / 会议名"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium text-slate-400">年份</span>
            <input
              type="number"
              value={form.year}
              onChange={(e) => set("year", e.target.value)}
              placeholder="2024"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium text-slate-400">DOI</span>
            <input
              value={form.doi}
              onChange={(e) => set("doi", e.target.value)}
              placeholder="10.xxxx/xxxx"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium text-slate-400">链接</span>
            <input
              type="url"
              value={form.url}
              onChange={(e) => set("url", e.target.value)}
              placeholder="https://…"
              className={inputCls}
            />
          </label>
          <label className="col-span-2 block">
            <span className="mb-1 block text-[10px] font-medium text-slate-400">引用键</span>
            <input
              value={form.cite_key}
              onChange={(e) => set("cite_key", e.target.value)}
              placeholder="Zotero cite key"
              className={inputCls}
            />
          </label>
        </div>

        {/* 复数标签编辑：独立 tag 写入 */}
        <div className="mt-2.5 grid grid-cols-1 gap-2.5">
          <TagEditor
            label="作者（可多个，回车或点 + 添加）"
            values={form.authors}
            onChange={(v) => set("authors", v)}
            placeholder="如：张三 / John Smith"
          />
          <TagEditor
            label="研究方向（可多个）"
            values={form.direction}
            onChange={(v) => set("direction", v)}
            placeholder="如：知识蒸馏"
          />
          <TagEditor
            label="数据集（可多个）"
            values={form.dataset}
            onChange={(v) => set("dataset", v)}
            placeholder="如：CIFAR-10"
          />
          <TagEditor
            label="标签（可多个）"
            values={form.tags}
            onChange={(v) => set("tags", v)}
            placeholder="如：深度学习"
          />
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium text-slate-400">摘要</span>
            <textarea
              value={form.abstract}
              onChange={(e) => set("abstract", e.target.value)}
              placeholder="论文摘要…"
              rows={4}
              className={`${inputCls} resize-none`}
            />
          </label>
        </div>
      </div>

      {/* 底部保存栏 */}
      <div className="border-t p-3">
        <button
          onClick={save}
          disabled={saving}
          className="w-full rounded-lg bg-accent py-2 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-50"
        >
          {saving ? "保存中…" : saved ? "已保存 ✓" : "保存元信息"}
        </button>
      </div>
    </div>
  );
}
