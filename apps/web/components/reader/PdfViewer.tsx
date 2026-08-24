"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Document, Page, pdfjs } from "react-pdf";
import MarkdownView from "./MarkdownView";
import {
  Annotation,
  AnnotationCreate,
  AnnotationKind,
  Chunk,
  Note,
  Rect,
  api,
  fetchPdfBlob,
} from "@/lib/api";
import ChunkPanel from "@/components/reader/ChunkPanel";
import MetaPanel from "@/components/reader/MetaPanel";
import SelectionToolbar, {
  getToolbarStore,
  setToolbarStore,
} from "@/components/reader/SelectionToolbar";

const KIND_META: Record<AnnotationKind, { label: string; color: string; alpha: string }> = {
  highlight: { label: "高亮", color: "#fde047", alpha: "59" },
  underline: { label: "下划线", color: "#38bdf8", alpha: "33" },
  note: { label: "批注", color: "#a5b4fc", alpha: "40" },
};

const SCALES = [0.7, 0.85, 1, 1.2, 1.5];

export default function PdfViewer({
  documentId,
  initialPageIndex,
}: {
  documentId: number;
  initialPageIndex?: number;
}) {
  const router = useRouter();
  const [pdfData, setPdfData] = useState<ArrayBuffer | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [selectedAnn, setSelectedAnn] = useState<Annotation | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [docNote, setDocNote] = useState("");
  const [tab, setTab] = useState<"annotations" | "notes" | "chunks" | "meta">("annotations");
  const [chunkCount, setChunkCount] = useState(0); // 分块总数（用于 tab 标题标记）

  // 主动拉取分块总数：不依赖分块面板挂载，进入页面即显示真实数量，
  // refreshKey 变化（外部圈选创建分块）时同步刷新
  const loadChunkCount = useCallback(async () => {
    try {
      const list = await api.get<Chunk[]>(`/api/v1/documents/${documentId}/chunks`);
      setChunkCount(list.length);
    } catch {
      // 静默失败，保持原值
    }
  }, [documentId]);

  const [chunkRefreshKey, setChunkRefreshKey] = useState(0);
  // 主动拉取分块总数：不依赖分块面板挂载，进入页面即显示真实数量，
  // refreshKey 变化（外部圈选创建分块）时同步刷新
  useEffect(() => {
    loadChunkCount();
  }, [loadChunkCount, chunkRefreshKey]);
  const [pageInput, setPageInput] = useState("1");
  const [error, setError] = useState("");
  // 顶部错误/提示横幅 5s 后自动消失，避免一直占用界面
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(""), 5000);
    return () => window.clearTimeout(t);
  }, [error]);
  const [parsedMd, setParsedMd] = useState("");
  const [parsedStatus, setParsedStatus] = useState<"loading" | "done" | "none">("none");
  const parsedRef = useRef<HTMLDivElement>(null);
  // 解析结果渲染模式：render=渲染公式/表格（默认），plain=源码直出（更快，可手动切换）
  const [mdMode, setMdMode] = useState<"render" | "plain">(() => {
    if (typeof window === "undefined") return "render";
    return window.localStorage.getItem("zot.mdMode") === "plain" ? "plain" : "render";
  });
  const toggleMdMode = () => {
    setMdMode((m) => {
      const next = m === "render" ? "plain" : "render";
      window.localStorage.setItem("zot.mdMode", next);
      return next;
    });
  };

  // 三列布局：原文 / 解析结果 / 批注栏
  // - 原文、解析结果列用 flex 权重分配内容区宽度（可拖拽分隔条）
  // - 批注栏为固定像素宽度（可拖拽调宽、可折叠到最右侧）
  const [pdfOn, setPdfOn] = useState(true); // 原文列可见
  const [parsedOn, setParsedOn] = useState(true); // 解析结果列可见
  const [pdfW, setPdfW] = useState(3); // 原文列权重
  const [parsedW, setParsedW] = useState(2); // 解析结果列权重
  const [annWidth, setAnnWidth] = useState(340); // 批注栏宽度(px)
  const [annCollapsed, setAnnCollapsed] = useState(false); // 批注栏折叠
  const mainRef = useRef<HTMLDivElement>(null);

  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);

  // 用 objectURL 而非 data，避免 pdf.js 加载时将 ArrayBuffer transfer/detach，
  // 导致视图切换重挂载时报 "Cannot perform Construct on a detached ArrayBuffer"
  const pdfUrl = useMemo(() => {
    if (!pdfData) return "";
    return URL.createObjectURL(new Blob([pdfData], { type: "application/pdf" }));
  }, [pdfData]);
  const pdfFile = useMemo(() => (pdfUrl ? { url: pdfUrl } : null), [pdfUrl]);

  // 卸载时释放 objectURL
  useEffect(
    () => () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    },
    [pdfUrl]
  );

  // ---------- 初始化：pdfjs worker + 数据加载 ----------
  useEffect(() => {
    if (typeof window === "undefined") return;
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();
    fetchPdfBlob(documentId)
      .then(setPdfData)
      .catch((e) => setError(e?.message ?? "PDF 加载失败"));
    loadAnnotations();
    loadNotes();
    // 加载解析结果（markdown）
    api
      .text(`/api/v1/documents/${documentId}/parsed`)
      .then((md) => {
        setParsedMd(md);
        setParsedStatus("done");
      })
      .catch(() => setParsedStatus("none"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);

  const loadAnnotations = useCallback(async () => {
    try {
      const list = await api.get<Annotation[]>(`/api/v1/documents/${documentId}/annotations`);
      setAnnotations(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : "标注加载失败");
    }
  }, [documentId]);

  const loadNotes = useCallback(async () => {
    try {
      const list = await api.get<Note[]>(`/api/v1/documents/${documentId}/notes`);
      setNotes(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : "笔记加载失败");
    }
  }, [documentId]);

  // ---------- 文本选择 → 浮动工具条 ----------
  useEffect(() => {
    function onMouseUp(e: MouseEvent) {
      // 点击工具条/面板时不触发
      if ((e.target as HTMLElement)?.closest("[data-no-select]")) return;
      // 下一帧读取选区：此时选区已落定、坐标已捕获，
      // 同时不阻塞 mouseup 事件循环（原 setTimeout(..., 20) 引入明显滞后感）
      requestAnimationFrame(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
        const node = sel.anchorNode;
        if (!node) return;
        const el = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null;
        // 解析结果视图选中 → 手动分块（无页面坐标）
        if (parsedRef.current && el && parsedRef.current.contains(el)) {
          const text = sel.toString().trim();
          if (!text) return;
          setToolbarStore({
            parsedSel: {
              x: Math.min(e.clientX, window.innerWidth - 200),
              y: Math.min(e.clientY, window.innerHeight - 80),
              text: text.slice(0, 200_000),
            },
          });
          return;
        }
        const textLayer = el?.closest(".react-pdf__Page__textContent") as HTMLElement | null;
        const pageEl = textLayer?.closest("[data-page-idx]") as HTMLElement | null;
        if (!textLayer || !pageEl) return;
        const pr = pageEl.getBoundingClientRect();
        const rects: Rect[] = [];
        for (let i = 0; i < sel.rangeCount; i++) {
          const crs = sel.getRangeAt(i).getClientRects();
          for (let j = 0; j < crs.length; j++) {
            const r = crs[j];
            if (r.width < 3 || r.height < 3) continue;
            rects.push({
              x: Math.min(1, Math.max(0, (r.left - pr.left) / pr.width)),
              y: Math.min(1, Math.max(0, (r.top - pr.top) / pr.height)),
              w: Math.min(1, r.width / pr.width),
              h: Math.min(1, r.height / pr.height),
            });
          }
        }
        if (!rects.length) return;
        setToolbarStore({
          toolbar: {
            x: Math.min(e.clientX, window.innerWidth - 260),
            y: Math.min(e.clientY, window.innerHeight - 120),
            pageIndex: Number(pageEl.dataset.pageIdx),
            rects,
            text: sel.toString().trim().slice(0, 2000),
          },
        });
      });
    }
    document.addEventListener("mouseup", onMouseUp);
    return () => document.removeEventListener("mouseup", onMouseUp);
  }, []);

  // ---------- 创建标注 ----------
  const createAnnotation = useCallback(
    async (kind: AnnotationKind, note?: string) => {
      const t = getToolbarStore().toolbar;
      if (!t) return;
      const body: AnnotationCreate = {
        kind,
        page_index: t.pageIndex,
        rects: t.rects,
        text: t.text,
        note,
        color: KIND_META[kind].color,
      };
      try {
        const ann = await api.post<Annotation>(
          `/api/v1/documents/${documentId}/annotations`,
          body
        );
        setAnnotations((a) => [...a, ann]);
        setToolbarStore({ toolbar: null });
        setSelectedAnn(ann);
        window.getSelection()?.removeAllRanges();
      } catch (e) {
        setError(e instanceof Error ? e.message : "创建标注失败");
      }
    },
    [documentId]
  );

  // ---------- PDF 圈选 → 创建分块 ----------
  const createChunkFromPdfSelection = useCallback(async () => {
    const t = getToolbarStore().toolbar;
    if (!t) return;
    try {
      await api.post(`/api/v1/documents/${documentId}/chunks`, {
        content: t.text,
        source: "manual",
        page_index: t.pageIndex,
      });
      setChunkRefreshKey((k) => k + 1);
      setToolbarStore({ toolbar: null });
      setTab("chunks");
      window.getSelection()?.removeAllRanges();
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建分块失败");
    }
  }, [documentId]);

  // ---------- 解析结果圈选 → 创建分块 ----------
  const createChunkFromParsedSelection = useCallback(async () => {
    const s = getToolbarStore().parsedSel;
    if (!s) return;
    try {
      await api.post(`/api/v1/documents/${documentId}/chunks`, {
        content: s.text,
        source: "manual",
      });
      setChunkRefreshKey((k) => k + 1);
      setToolbarStore({ parsedSel: null });
      setTab("chunks");
      window.getSelection()?.removeAllRanges();
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建分块失败");
    }
  }, [documentId]);

  // ---------- 更新 / 删除标注 ----------
  async function updateAnnotation(ann: Annotation, patch: Partial<Annotation>) {
    try {
      const updated = await api.patch<Annotation>(`/api/v1/annotations/${ann.id}`, patch);
      setAnnotations((list) => list.map((a) => (a.id === ann.id ? updated : a)));
      setSelectedAnn(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : "更新标注失败");
    }
  }

  async function deleteAnnotation(ann: Annotation) {
    if (!window.confirm("删除该标注及其笔记？")) return;
    try {
      await api.del(`/api/v1/annotations/${ann.id}`);
      setAnnotations((list) => list.filter((a) => a.id !== ann.id));
      setNotes((list) =>
        list.filter((n) => !(n.target_type === "annotation" && n.target_id === ann.id))
      );
      setSelectedAnn(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除标注失败");
    }
  }

  // ---------- 笔记 CRUD ----------
  async function addDocNote() {
    const content = docNote.trim();
    if (!content) return;
    try {
      const note = await api.post<Note>(`/api/v1/documents/${documentId}/notes`, {
        target_type: "document",
        content,
      });
      setNotes((list) => [note, ...list]);
      setDocNote("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "添加笔记失败");
    }
  }

  async function addAnnotationNote() {
    const content = noteDraft.trim();
    if (!selectedAnn || !content) return;
    try {
      const note = await api.post<Note>(`/api/v1/documents/${documentId}/notes`, {
        target_type: "annotation",
        target_id: selectedAnn.id,
        content,
      });
      setNotes((list) => [note, ...list]);
      setNoteDraft("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "添加笔记失败");
    }
  }

  async function updateNote(note: Note, content: string) {
    if (!content.trim()) return;
    try {
      const updated = await api.patch<Note>(`/api/v1/notes/${note.id}`, { content });
      setNotes((list) => list.map((n) => (n.id === note.id ? updated : n)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "更新笔记失败");
    }
  }

  async function deleteNote(noteId: number) {
    try {
      await api.del(`/api/v1/notes/${noteId}`);
      setNotes((list) => list.filter((n) => n.id !== noteId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除笔记失败");
    }
  }

  // ---------- 跳转 ----------
  function jumpTo(pageIndex: number, annId?: number) {
    const el = pageRefs.current.get(pageIndex);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (annId != null) {
      const flash = el?.querySelector(`[data-ann-id="${annId}"]`);
      if (flash) {
        flash.classList.add("ann-flash");
        window.setTimeout(() => flash.classList.remove("ann-flash"), 1600);
      }
    }
  }

  // 外部定位：initialPageIndex（0-based）→ PDF 加载后滚动到对应页。
  // Page 元素是异步渲染的，用 interval 重试兜底直到目标页挂载。
  useEffect(() => {
    if (initialPageIndex == null || numPages === 0) return;
    const idx = Math.min(initialPageIndex, numPages - 1);
    setPageInput(String(idx + 1));
    let tries = 0;
    const timer = window.setInterval(() => {
      const el = pageRefs.current.get(idx);
      if (el) {
        el.scrollIntoView({ behavior: "auto", block: "start" });
        window.clearInterval(timer);
      } else if (++tries >= 10) {
        window.clearInterval(timer);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [numPages, initialPageIndex]);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, Annotation[]>();
    for (const a of annotations) {
      const list = map.get(a.page_index) ?? [];
      list.push(a);
      map.set(a.page_index, list);
    }
    return map;
  }, [annotations]);

  const docNotes = useMemo(
    () => notes.filter((n) => n.target_type === "document"),
    [notes]
  );
  const annNotes = useMemo(
    () =>
      selectedAnn
        ? notes.filter((n) => n.target_type === "annotation" && n.target_id === selectedAnn.id)
        : [],
    [notes, selectedAnn]
  );

  function renderOverlay(pageIndex: number) {
    const pageAnns = annotationsByPage.get(pageIndex) ?? [];
    return pageAnns.map((a) => {
      const meta = KIND_META[a.kind] ?? KIND_META.highlight;
      const color = a.color ?? meta.color;
      const base =
        a.kind === "underline"
          ? { borderBottom: `2px solid ${color}` }
          : { backgroundColor: `${color}${meta.alpha}` };
      const clickStyle =
        a.kind === "note" ? { backgroundColor: `${color}40`, borderLeft: `3px solid ${color}` } : {};
      return (
        <div
          key={a.id}
          data-ann-id={a.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedAnn(a);
          }}
          className="group pointer-events-none absolute cursor-pointer"
          style={{ left: 0, top: 0, right: 0, bottom: 0 }}
        >
          {a.rects.map((r, i) => (
            <div
              key={i}
              className="pointer-events-auto absolute"
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
                ...base,
                ...clickStyle,
              }}
            />
          ))}
          {a.kind === "note" && (
            <div
              className="pointer-events-auto absolute flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold text-white shadow-sm"
              style={{ right: -6, top: -6, backgroundColor: color }}
              title="批注"
            >
              N
            </div>
          )}
        </div>
      );
    });
  }

  // ---- 视图开关：两个都开才并列，只开一个则独占内容区；不允许全关 ----
  const togglePdf = () => {
    if (pdfOn && !parsedOn) return; // 保留至少一个视图
    setPdfOn(!pdfOn);
  };
  const toggleParsed = () => {
    if (parsedOn && !pdfOn) return;
    setParsedOn(!parsedOn);
  };

  // ---- 拖拽分隔条 ----
  const clampNum = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const finishDrag = (onMove: (ev: MouseEvent) => void) => {
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };
  // 拖动「原文 | 解析结果」分隔条：调整两列权重
  const startPdfDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const rect = mainRef.current?.getBoundingClientRect();
    if (!rect) return;
    const annW = annCollapsed ? 0 : annWidth;
    const divW = 12; // 两条 6px 分隔条
    const contentW = Math.max(200, rect.width - annW - divW);
    const startX = e.clientX;
    const sPdfW = pdfW;
    const sParsedW = parsedW;
    const pdfPix = (sPdfW / (sPdfW + sParsedW)) * contentW;
    finishDrag((ev) => {
      const np = clampNum(pdfPix + (ev.clientX - startX), 160, contentW - 160);
      setPdfW((sParsedW * np) / (contentW - np));
    });
  };
  // 拖动「解析结果 | 批注栏」分隔条：调整批注栏宽度
  // 分隔条在批注栏左侧：向右拖动 = 批注栏变窄，宽度应减去位移量
  const startAnnDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = annWidth;
    finishDrag((ev) => {
      setAnnWidth(clampNum(startW - (ev.clientX - startX), 220, 640));
    });
  };

  return (
    <div className="flex h-screen flex-col bg-slate-100">
      {/* 顶栏 */}
      <div className="flex items-center gap-3 border-b bg-white px-4 py-2 shadow-sm">
        <button
          onClick={() => {
            // 返回上一页（从 AI 对话/文献库跳转过来时回到来源页面）；
            // 无历史记录（直接打开阅读器）时兜底回文献库
            if (window.history.length > 1) router.back();
            else router.replace("/library");
          }}
          className="text-sm text-slate-400 hover:text-accent"
          title="返回上一页"
        >
          ← 返回
        </button>
        {/* 翻页控件（原文列常驻显示） */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => jumpTo(Math.max(0, Number(pageInput || 1) - 2))}
            className="rounded-md border px-2 py-1 text-xs hover:bg-slate-50"
            disabled={!numPages}
          >
            上一页
          </button>
          <input
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const p = Math.min(numPages, Math.max(1, Number(pageInput) || 1));
                jumpTo(p - 1);
                setPageInput(String(p));
              }
            }}
            className="w-12 rounded-md border px-1 py-1 text-center text-xs"
          />
          <span className="text-xs text-slate-400">/ {numPages}</span>
          <button
            onClick={() => jumpTo(Math.min(numPages - 1, Number(pageInput || 1)))}
            className="rounded-md border px-2 py-1 text-xs hover:bg-slate-50"
            disabled={!numPages}
          >
            下一页
          </button>
        </div>
        {/* 缩放按钮 */}
        <div className="flex items-center gap-1">
          {SCALES.map((s) => (
            <button
              key={s}
              onClick={() => setScale(s)}
              className={`rounded-md px-2 py-1 text-xs ${
                scale === s ? "bg-accent text-white" : "text-slate-500 hover:bg-slate-100"
              }`}
            >
              {s * 100}%
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {/* 视图切换：两个都亮=并列，只亮一个=只显示该视图 */}
          <div className="flex overflow-hidden rounded-md border">
            <button
              onClick={togglePdf}
              title="原文视图"
              className={`px-3 py-1 text-xs font-medium transition-colors ${
                pdfOn ? "bg-accent text-white" : "text-slate-500 hover:bg-slate-100"
              }`}
            >
              原文
            </button>
            <button
              onClick={toggleParsed}
              title="解析结果视图"
              className={`px-3 py-1 text-xs font-medium transition-colors ${
                parsedOn ? "bg-accent text-white" : "text-slate-500 hover:bg-slate-100"
              }`}
            >
              解析结果
            </button>
          </div>
          <button
            onClick={toggleMdMode}
            title={
              mdMode === "render"
                ? "渲染模式：公式/表格已渲染。切换为源码模式可提升大文档滚动流畅度"
                : "源码模式：公式/表格以源码显示，交互最流畅。切换回渲染模式会重新渲染，可能短暂卡顿"
            }
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              mdMode === "render"
                ? "bg-amber-100 text-amber-700 hover:bg-amber-200"
                : "bg-slate-100 text-slate-500 hover:bg-slate-200"
            }`}
          >
            {mdMode === "render" ? "渲染模式" : "源码模式"}
          </button>
          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-600">
            {annotations.length} 条标注
          </span>
        </div>
      </div>

      {error && (
        <div className="border-b border-red-100 bg-red-50 px-4 py-1.5 text-xs text-red-600">
          {error}
        </div>
      )}

      {/* 主区：三列并排（原文 | 解析结果 | 批注栏），列宽可拖拽调整 */}
      <div ref={mainRef} className="flex min-h-0 flex-1">
        {pdfOn && (
        <>
        {/* 原文列 */}
        <div
          ref={scrollRef}
          style={{ flexGrow: parsedOn ? pdfW : 1, flexBasis: 0 }}
          className="min-w-0 overflow-auto px-6 py-4"
        >
          {pdfData && (
            <Document
              file={pdfFile}
              onLoadSuccess={({ numPages: n }) => {
                setNumPages(n);
                setPageInput("1");
              }}
              onLoadError={(err) => setError(String(err))}
              loading={
                <div className="py-20 text-center text-sm text-slate-400">PDF 加载中…</div>
              }
            >
              {Array.from({ length: numPages }, (_, i) => (
                <div
                  key={i}
                  data-page-idx={i}
                  ref={(el) => {
                    if (el) pageRefs.current.set(i, el);
                    else pageRefs.current.delete(i);
                  }}
                  className="relative mx-auto mb-4 w-fit shadow-md"
                >
                  <Page
                    pageNumber={i + 1}
                    scale={scale}
                    renderTextLayer
                    renderAnnotationLayer
                    loading={
                      <div className="flex h-[600px] w-[440px] items-center justify-center rounded bg-white text-xs text-slate-300">
                        页面 {i + 1} 渲染中…
                      </div>
                    }
                  />
                  <div className="pointer-events-none absolute inset-0 z-10">
                    {renderOverlay(i)}
                  </div>
                </div>
              ))}
            </Document>
          )}
          {!pdfData && !error && (
            <div className="py-20 text-center text-sm text-slate-400">正在加载 PDF…</div>
          )}
        </div>
        {parsedOn && (
          <div
            onMouseDown={startPdfDrag}
            title="拖动调整列宽"
            className="w-1.5 shrink-0 cursor-col-resize bg-slate-200 transition-colors hover:bg-accent"
          />
        )}
        </>
        )}
        {parsedOn && (
        <>
        {/* 解析结果列（可圈选文本手动分块） */}
        <div
          ref={parsedRef}
          style={{ flexGrow: pdfOn ? parsedW : 1, flexBasis: 0 }}
          className="min-w-0 overflow-auto bg-white"
        >
          {parsedStatus === "loading" && (
            <div className="py-20 text-center text-sm text-slate-400">解析结果加载中…</div>
          )}
          {parsedStatus === "none" && (
            <div className="py-20 text-center text-sm text-slate-400">
              暂无解析结果，请稍后刷新或等待解析完成
            </div>
          )}
          {parsedStatus === "done" && <MarkdownView md={parsedMd} mode={mdMode} />}
        </div>
        {!annCollapsed && (
          <div
            onMouseDown={startAnnDrag}
            title="拖动调整列宽"
            className="w-1.5 shrink-0 cursor-col-resize bg-slate-200 transition-colors hover:bg-accent"
          />
        )}
        </>
        )}
        {annCollapsed ? (
          /* 折叠后的窄条：贴在最右侧，点击展开 */
          <div className="flex w-7 shrink-0 flex-col items-center border-l bg-white pt-3">
            <button
              onClick={() => setAnnCollapsed(false)}
              title="展开批注栏"
              className="rounded px-1 py-2 text-xs text-slate-400 hover:text-accent"
            >
              ◀
            </button>
          </div>
        ) : (
        /* 右侧面板（批注栏） */
        <div
          style={{ width: annWidth }}
          className="flex shrink-0 flex-col border-l bg-white"
        >
          <div className="flex border-b">
            {(["annotations", "notes", "chunks", "meta"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`flex-1 py-2.5 text-sm font-medium ${
                  tab === t
                    ? "border-b-2 border-accent text-accent"
                    : "text-slate-400 hover:text-slate-600"
                }`}
              >
                {t === "annotations"
                  ? `批注 (${annotations.length})`
                  : t === "notes"
                  ? `笔记 (${docNotes.length})`
                  : t === "chunks"
                  ? `分块 (${chunkCount})`
                  : "元信息"}
              </button>
            ))}
            <button
              onClick={() => setAnnCollapsed(true)}
              title="折叠批注栏"
              className="px-2.5 text-xs text-slate-400 hover:text-accent"
            >
              ▶
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {tab === "annotations" ? (
              selectedAnn ? (
                <AnnotationDetail
                  key={selectedAnn.id}
                  ann={selectedAnn}
                  notes={annNotes}
                  onBack={() => setSelectedAnn(null)}
                  onUpdate={(patch) => updateAnnotation(selectedAnn, patch)}
                  onDelete={() => deleteAnnotation(selectedAnn)}
                  onJump={() => jumpTo(selectedAnn.page_index, selectedAnn.id)}
                  noteDraft={noteDraft}
                  setNoteDraft={setNoteDraft}
                  onAddNote={addAnnotationNote}
                  onUpdateNote={updateNote}
                  onDeleteNote={deleteNote}
                />
              ) : (
                <div className="divide-y">
                  {annotations.length === 0 && (
                    <div className="px-4 py-10 text-center text-xs text-slate-400">
                      选中 PDF 文本即可高亮 / 下划线 / 批注
                    </div>
                  )}
                  {Array.from(annotationsByPage.entries())
                    .sort((a, b) => a[0] - b[0])
                    .map(([pageIdx, list]) => (
                      <div key={pageIdx} className="px-3 py-2">
                        <div className="mb-1 text-[10px] font-semibold uppercase text-slate-400">
                          第 {pageIdx + 1} 页
                        </div>
                        {list.map((a) => (
                          <button
                            key={a.id}
                            onClick={() => setSelectedAnn(a)}
                            className="mb-1 block w-full rounded-lg p-2 text-left text-xs hover:bg-slate-50"
                          >
                            <span
                              className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle"
                              style={{ backgroundColor: a.color ?? KIND_META[a.kind].color }}
                            />
                            <span className="text-slate-500">{KIND_META[a.kind].label}</span>
                            <div className="mt-0.5 line-clamp-2 text-slate-700">
                              {a.kind === "note"
                                ? a.note || a.text || "(空)"
                                : a.text || "(空)"}
                            </div>
                          </button>
                        ))}
                      </div>
                    ))}
                </div>
              )
            ) : tab === "notes" ? (
              <div className="flex h-full flex-col">
                <div className="flex-1 divide-y overflow-auto px-3">
                  {docNotes.length === 0 && (
                    <div className="py-10 text-center text-xs text-slate-400">暂无文档笔记</div>
                  )}
                  {docNotes.map((n) => (
                    <NoteItem
                      key={n.id}
                      note={n}
                      onUpdate={(c) => updateNote(n, c)}
                      onDelete={() => deleteNote(n.id)}
                    />
                  ))}
                </div>
                <div className="border-t p-3">
                  <textarea
                    value={docNote}
                    onChange={(e) => setDocNote(e.target.value)}
                    placeholder="记录文档级笔记…"
                    className="h-16 w-full resize-none rounded-lg border p-2 text-xs focus:border-accent focus:outline-none"
                  />
                  <button
                    onClick={addDocNote}
                    className="mt-2 w-full rounded-lg bg-accent py-1.5 text-xs font-medium text-white hover:opacity-90"
                  >
                    添加笔记
                  </button>
                </div>
              </div>
            ) : tab === "chunks" ? (
              <ChunkPanel
                documentId={documentId}
                refreshKey={chunkRefreshKey}
                onError={setError}
                onLocatePage={(pi) => jumpTo(pi)}
                onCountChange={setChunkCount}
              />
            ) : (
              <MetaPanel documentId={documentId} onError={setError} />
            )}
          </div>
        </div>
        )}
      </div>

      {/* 浮动工具条 */}
      <SelectionToolbar
        onHighlight={() => createAnnotation("highlight")}
        onUnderline={() => createAnnotation("underline")}
        onNote={(note) => createAnnotation("note", note)}
        onPdfChunk={createChunkFromPdfSelection}
        onParsedChunk={createChunkFromParsedSelection}
      />
    </div>
  );
}

// ==================== 标注详情 ====================
function AnnotationDetail(props: {
  ann: Annotation;
  notes: Note[];
  onBack: () => void;
  onUpdate: (patch: Partial<Annotation>) => void;
  onDelete: () => void;
  onJump: () => void;
  noteDraft: string;
  setNoteDraft: (v: string) => void;
  onAddNote: () => void;
  onUpdateNote: (note: Note, content: string) => void;
  onDeleteNote: (id: number) => void;
}) {
  const {
    ann, notes, onBack, onUpdate, onDelete, onJump,
    noteDraft, setNoteDraft, onAddNote, onUpdateNote, onDeleteNote,
  } = props;
  const [noteText, setNoteText] = useState(ann.note ?? "");
  const meta = KIND_META[ann.kind] ?? KIND_META.highlight;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <button onClick={onBack} className="text-xs text-slate-400 hover:text-slate-600">
          ← 返回列表
        </button>
        <span
          className="rounded-full px-2 py-0.5 text-[10px] font-medium text-white"
          style={{ backgroundColor: ann.color ?? meta.color }}
        >
          {meta.label}
        </span>
        <div className="ml-auto flex gap-1">
          <button
            onClick={onJump}
            className="rounded px-1.5 py-0.5 text-xs text-accent hover:bg-slate-100"
          >
            定位
          </button>
          <button
            onClick={onDelete}
            className="rounded px-1.5 py-0.5 text-xs text-red-500 hover:bg-red-50"
          >
            删除
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-auto px-3 py-2">
        <div className="mb-2 text-[10px] text-slate-400">
          第 {ann.page_index + 1} 页 · {ann.rects.length} 段
        </div>
        {ann.text && (
          <blockquote className="mb-3 rounded-lg bg-slate-50 p-2 text-xs leading-relaxed text-slate-700">
            “{ann.text}”
          </blockquote>
        )}
        {ann.kind === "note" && (
          <div className="mb-3">
            <textarea
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              onBlur={() => {
                if (noteText !== (ann.note ?? "")) onUpdate({ note: noteText });
              }}
              placeholder="批注内容…"
              className="h-24 w-full resize-none rounded-lg border p-2 text-xs focus:border-accent focus:outline-none"
            />
          </div>
        )}
        <div className="mb-1 text-[10px] font-semibold uppercase text-slate-400">
          关联笔记 ({notes.length})
        </div>
        <div className="divide-y">
          {notes.map((n) => (
            <NoteItem key={n.id} note={n} onUpdate={(c) => onUpdateNote(n, c)} onDelete={() => onDeleteNote(n.id)} />
          ))}
        </div>
      </div>
      <div className="border-t p-3">
        <textarea
          value={noteDraft}
          onChange={(e) => setNoteDraft(e.target.value)}
          placeholder="给这条标注添加笔记…"
          className="h-16 w-full resize-none rounded-lg border p-2 text-xs focus:border-accent focus:outline-none"
        />
        <button
          onClick={onAddNote}
          className="mt-2 w-full rounded-lg bg-accent py-1.5 text-xs font-medium text-white hover:opacity-90"
        >
          添加笔记
        </button>
      </div>
    </div>
  );
}

// ==================== 笔记项 ====================
function NoteItem(props: {
  note: Note;
  onUpdate: (content: string) => void;
  onDelete: () => void;
}) {
  const { note, onUpdate, onDelete } = props;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.content);

  return (
    <div className="group px-1 py-2">
      {editing ? (
        <div>
          <textarea
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-16 w-full resize-none rounded-lg border p-2 text-xs focus:border-accent focus:outline-none"
          />
          <div className="mt-1 flex justify-end gap-1.5">
            <button
              onClick={() => {
                setEditing(false);
                setText(note.content);
              }}
              className="rounded px-2 py-0.5 text-[10px] text-slate-400 hover:bg-slate-100"
            >
              取消
            </button>
            <button
              onClick={() => {
                onUpdate(text);
                setEditing(false);
              }}
              className="rounded bg-accent px-2 py-0.5 text-[10px] font-medium text-white"
            >
              保存
            </button>
          </div>
        </div>
      ) : (
        <div
          onClick={() => {
            setEditing(true);
            setText(note.content);
          }}
          className="cursor-text whitespace-pre-wrap text-xs leading-relaxed text-slate-700"
        >
          {note.content}
        </div>
      )}
      <div className="mt-1 flex justify-end gap-2 opacity-0 transition group-hover:opacity-100">
        <button
          onClick={() => {
            setEditing(true);
            setText(note.content);
          }}
          className="text-[10px] text-slate-400 hover:text-accent"
        >
          编辑
        </button>
        <button onClick={onDelete} className="text-[10px] text-slate-400 hover:text-red-500">
          删除
        </button>
      </div>
    </div>
  );
}
