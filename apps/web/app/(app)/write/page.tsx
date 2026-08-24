"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MarkdownView, { normalizeLatexEscapes } from "@/components/reader/MarkdownView";
import KnowledgeGraph from "@/components/library/KnowledgeGraph";
import {
  ApiError,
  ChatSource,
  Draft,
  DraftSection,
  FacetItem,
  GraphNode,
  Library,
  LibraryGraph,
  PromptPreviewResult,
  SectionRelation,
  createDraft,
  deleteDraft,
  generateDraftOutline,
  generateDraftSection,
  getLibraryFacets,
  getLibraryGraph,
  getWriteSystemPrompt,
  listDrafts,
  previewDraftSectionPrompt,
  saveDraftSections,
  searchDraftSection,
  updateDraft,
} from "@/lib/api";
import { api } from "@/lib/api";

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : `${d.getMonth() + 1}/${d.getDate()}`;
}

function genId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `s_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 旧版稿件（content/result 整篇）兼容：初始化为单个根节，用户可继续编辑后保存。 */
function normalizeSections(d: Draft): DraftSection[] {
  if (d.sections && d.sections.length > 0) return d.sections;
  const c = (d.content || "").trim();
  const r = (d.result || "").trim();
  if (c || r) return [{ id: "legacy", level: 1, title: "", notes: c, result: r }];
  return [];
}

/** 清理 AI 生成的正文：若开头是「# 标题」且与本节标题重复，则去掉该标题行（防御 AI 误输出标题） */
function stripDupHeading(result: string, title: string): string {
  const t = (title || "").trim();
  if (!t || !result) return result;
  const first = (result.split("\n")[0] || "").trim();
  const m = first.match(/^#{1,6}\s+(.+)$/);
  if (m && m[1].trim() === t) {
    return result.split("\n").slice(1).join("\n").replace(/^\n+/, "");
  }
  return result;
}

const PLACEHOLDER_TITLE = "未命名稿件"; // 与后端 write.py 的 _DEFAULT_TITLE 一致

/** 按大纲顺序拼接全文 Markdown：文档正式标题（#）+ 各小节标题（按层级）+ 正文（自动去除正文中重复的标题行） */
function buildFullText(docTitle: string, sections: DraftSection[]): string {
  const t = (docTitle || "").trim();
  const head = t && t !== PLACEHOLDER_TITLE ? `# ${t}` : "";
  const body = sections
    .map((s) => {
      const st = (s.title || "").trim();
      const r = normalizeLatexEscapes(stripDupHeading(s.result || "", s.title).trim());
      const sh = st ? `${"#".repeat(Math.max(1, Math.min(3, s.level)))} ${st}` : "";
      return [sh, r].filter(Boolean).join("\n\n");
    })
    .filter(Boolean)
    .join("\n\n");
  return [head, body].filter(Boolean).join("\n\n");
}

export default function WritePage() {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [libraries, setLibraries] = useState<Library[]>([]);

  // 当前稿件编辑状态
  const [title, setTitle] = useState(""); // 稿件名（顶栏/列表展示）
  const [docTitle, setDocTitle] = useState(""); // 文档正式标题（论文题目，纳入大纲/全文/AI 提示词，与稿件名分离）
  const [libId, setLibId] = useState<number | "">("");
  const draftLib = libraries.find((l) => l.id === Number(libId));
  const [sections, setSections] = useState<DraftSection[]>([]);
  const sectionsRef = useRef<DraftSection[]>([]);
  sectionsRef.current = sections;
  // 同步更新 state 与 ref：React 的 setState(updater) 是延迟到渲染阶段才执行的，
  // 因此不能在 updater 里同步 ref（如 updateSection 后立即 flushSave() 会读到旧数据）。
  // 这里基于当前 ref 立即计算新值并同步 ref，再更新 state，保证紧随其后的读取/保存拿到最新数据。
  const setSectionsSynced = useCallback(
    (updater: DraftSection[] | ((prev: DraftSection[]) => DraftSection[])) => {
      const next = typeof updater === "function" ? updater(sectionsRef.current) : updater;
      sectionsRef.current = next;
      setSections(next);
    },
    [],
  );
  const [newTitle, setNewTitle] = useState("");

  // 稿件会话信息弹窗（标题 / 挂载库 / 系统提示词）
  const [detailDraft, setDetailDraft] = useState<Draft | null>(null);
  const [detailTitle, setDetailTitle] = useState("");
  const [detailLibId, setDetailLibId] = useState<number | "">("");
  const [detailSystem, setDetailSystem] = useState("");
  const [savingDetail, setSavingDetail] = useState(false);
  const [delDraftConfirm, setDelDraftConfirm] = useState(false);

  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [searchingId, setSearchingId] = useState<string | null>(null);
  // 各库的所属（块 section）选项缓存（facets），key 为库 id，用于节级检索「所属」多选
  const [belongingsByLibrary, setBelongingsByLibrary] = useState<Record<number, FacetItem[]>>({});

  // 图谱调整弹窗：全库图谱 + 命中高亮 + 手动增减节点
  interface GraphAdjustState {
    sectionId: string;
    libId: number;
    graph: LibraryGraph | null;
    selected: Set<string>; // chunk 节点 id（chunk-{chunk_id}）
    scores: Map<number, number>; // chunk_id → 检索分数（右侧列表按分从高到低排序）
    sectionFilters: Set<string>; // 所属 section 筛选（空集 = 全部显示）
    loading: boolean;
  }
  const [graphAdjust, setGraphAdjust] = useState<GraphAdjustState | null>(null);

  // 检索引用详情弹窗：查看原始分块完整信息
  interface SourceDetailState {
    section: DraftSection;
    source: ChatSource;
    detail: {
      content: string;
      section: string | null;
      source: string | null;
      seq: number | null;
      token_count: number | null;
      page_index: number | null;
      char_start: number | null;
      char_end: number | null;
      document_title: string;
      document_id: number;
      score: number;
      reranked: boolean;
    } | null;
    loading: boolean;
  }
  const [sourceDetail, setSourceDetail] = useState<SourceDetailState | null>(null);

  // 提示词预览弹窗：展示「按节生成」时将发送给 AI 的完整提示词（与真实生成一致）
  const [promptPreview, setPromptPreview] = useState<{
    section: DraftSection;
    loading: boolean;
    data: PromptPreviewResult | null;
    error: string;
  } | null>(null);

  const [rightMode, setRightMode] = useState<"preview" | "edit" | "full">("preview");
  const [error, setError] = useState("");

  // AI 生成框架弹窗（新建稿件初始 / 大纲为空时）
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outlinePrompt, setOutlinePrompt] = useState("");
  const [outlineLoading, setOutlineLoading] = useState(false);

  const saveTimer = useRef<number | null>(null);
  const genRef = useRef<AbortController | null>(null);

  const active = drafts.find((d) => d.id === activeId) ?? null;

  // ---------- 保存（debounce 整树保存 + 切换前 flush） ----------

  const saveNow = useCallback(async (): Promise<Draft | null> => {
    if (!activeId) return null;
    setSaveState("saving");
    try {
      const updated = await saveDraftSections(activeId, sectionsRef.current);
      setDrafts((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      setSaveState("saved");
      return updated;
    } catch (e) {
      setSaveState("error");
      setError(e instanceof ApiError ? e.message : "保存失败");
      return null;
    }
  }, [activeId]);

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void saveNow();
    }, 800);
  }, [saveNow]);

  const flushSave = useCallback(async () => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    await saveNow();
  }, [saveNow]);

  const abortGen = useCallback(() => {
    genRef.current?.abort();
    genRef.current = null;
    setGeneratingId(null);
  }, []);

  // ---------- 初次加载 ----------

  useEffect(() => {
    Promise.all([listDrafts(), api.get<Library[]>("/api/v1/libraries")])
      .then(([ds, libs]) => {
        setDrafts(ds);
        setLibraries(libs);
        if (ds.length > 0) {
          setActiveId(ds[0].id);
          setTitle(ds[0].title);
          setDocTitle(ds[0].doc_title || "");
          setLibId(ds[0].library_id ?? "");
          setSectionsSynced(normalizeSections(ds[0]));
        }
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "加载失败"));
  }, []);

  // 错误横幅 5s 自动消失
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(""), 5000);
    return () => window.clearTimeout(t);
  }, [error]);

  // ---------- 稿件操作 ----------

  const openDraft = useCallback(
    async (id: number) => {
      if (id === activeId) return;
      abortGen();
      await flushSave();
      const d = drafts.find((x) => x.id === id);
      if (!d) return;
      setActiveId(id);
      setTitle(d.title);
      setDocTitle(d.doc_title || "");
      setLibId(d.library_id ?? "");
      setSectionsSynced(normalizeSections(d));
      setRightMode("preview");
    },
    [activeId, drafts, flushSave, abortGen],
  );

  const newDraft = useCallback(async () => {
    abortGen();
    await flushSave();
    try {
      const d = await createDraft({ title: newTitle.trim() || undefined });
      setDrafts((prev) => [d, ...prev]);
      setNewTitle("");
      setActiveId(d.id);
      setTitle(d.title);
      setDocTitle(d.doc_title || "");
      setLibId("");
      setSectionsSynced([]);
      setRightMode("preview");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "新建稿件失败");
    }
  }, [flushSave, abortGen, newTitle]);

  // ---------- AI 生成框架 ----------

  const genOutline = useCallback(async () => {
    if (!active || !outlinePrompt.trim()) return;
    setOutlineLoading(true);
    setError("");
    try {
      const res = await generateDraftOutline(active.id, { prompt: outlinePrompt.trim() });
      setSectionsSynced(res.sections);
      // AI 生成的论文题目写入「文档正式标题」（与稿件名相互独立，不覆盖稿件名）
      if (res.title) {
        setDocTitle(res.title);
        setDrafts((prev) => prev.map((d) => (d.id === active.id ? { ...d, doc_title: res.title ?? d.doc_title } : d)));
      }
      await flushSave();
      setOutlineOpen(false);
      setOutlinePrompt("");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "AI 生成框架失败，请重试");
    } finally {
      setOutlineLoading(false);
    }
  }, [active, outlinePrompt, flushSave]);

  // ---------- 大纲树操作 ----------

  const updateSection = useCallback(
    (sid: string, patch: Partial<DraftSection>) => {
      setSectionsSynced((prev) => prev.map((s) => (s.id === sid ? { ...s, ...patch } : s)));
      scheduleSave();
    },
    [scheduleSave],
  );

  // ---------- 上下文关联（引用其它章节并描述关系，生成时按需注入其写作要点） ----------

  const [relationPickerId, setRelationPickerId] = useState<string | null>(null);

  const setSectionRelations = useCallback(
    (sid: string, updater: (rels: SectionRelation[]) => SectionRelation[]) => {
      setSectionsSynced((prev) =>
        prev.map((s) => (s.id === sid ? { ...s, relations: updater(s.relations || []) } : s)),
      );
      scheduleSave();
    },
    [scheduleSave],
  );

  const toggleRelation = useCallback(
    (sid: string, targetId: string) =>
      setSectionRelations(sid, (rels) =>
        rels.some((r) => r.target_id === targetId)
          ? rels.filter((r) => r.target_id !== targetId)
          : [...rels, { target_id: targetId, note: "" }],
      ),
    [setSectionRelations],
  );

  const updateRelationNote = useCallback(
    (sid: string, targetId: string, note: string) =>
      setSectionRelations(sid, (rels) =>
        rels.map((r) => (r.target_id === targetId ? { ...r, note } : r)),
      ),
    [setSectionRelations],
  );

  const removeRelation = useCallback(
    (sid: string, targetId: string) =>
      setSectionRelations(sid, (rels) => rels.filter((r) => r.target_id !== targetId)),
    [setSectionRelations],
  );

  // 按需加载稿件级与各节独立挂载库的「所属」（块 section）选项（用于节级检索过滤）
  useEffect(() => {
    const need = new Set<number>();
    if (libId !== "") need.add(Number(libId));
    for (const s of sections) {
      if (s.library_id != null && s.library_id !== -1) need.add(s.library_id);
    }
    for (const id of need) {
      if (!belongingsByLibrary[id]) {
        getLibraryFacets(id)
          .then((f) => setBelongingsByLibrary((prev) => ({ ...prev, [id]: f.belongings })))
          .catch(() => {
            /* 所属加载失败不阻塞编辑 */
          });
      }
    }
  }, [libId, sections, belongingsByLibrary]);

  const addSection = useCallback(
    (afterId: string | null, asChild: boolean) => {
      setSectionsSynced((prev) => {
        const next = [...prev];
        const item: DraftSection = { id: genId(), level: 1, title: "", notes: "", result: "" };
        if (afterId === null) {
          next.push(item);
        } else {
          const idx = next.findIndex((s) => s.id === afterId);
          if (idx < 0) return prev;
          item.level = asChild ? Math.min(3, (next[idx].level || 1) + 1) : next[idx].level || 1;
          next.splice(idx + 1, 0, item);
        }
        return next;
      });
      scheduleSave();
    },
    [scheduleSave],
  );

  const removeSection = useCallback(
    (sid: string) => {
      if (generatingId === sid) abortGen();
      setSectionsSynced((prev) => {
        const idx = prev.findIndex((s) => s.id === sid);
        if (idx < 0) return prev;
        const level = prev[idx].level;
        const next = [...prev];
        let end = idx + 1;
        while (end < next.length && next[end].level > level) end++;
        next.splice(idx, end - idx);
        return next;
      });
      scheduleSave();
    },
    [generatingId, abortGen, scheduleSave],
  );

  /** 提升该小节层级（连同其连续子标题一起提升一级，保持内部层级关系） */
  const promoteSection = useCallback(
    (sid: string) => {
      setSectionsSynced((prev) => {
        const idx = prev.findIndex((s) => s.id === sid);
        if (idx < 0 || (prev[idx].level || 1) <= 1) return prev;
        const level = prev[idx].level;
        let end = idx + 1;
        while (end < prev.length && prev[end].level > level) end++;
        return prev.map((s, i) => (i >= idx && i < end ? { ...s, level: Math.max(1, s.level - 1) } : s));
      });
      scheduleSave();
    },
    [scheduleSave],
  );

  /** 降低该小节层级（仅当前块，其子标题保持不动） */
  const demoteSection = useCallback(
    (sid: string) => {
      setSectionsSynced((prev) => {
        const idx = prev.findIndex((s) => s.id === sid);
        if (idx < 0 || (prev[idx].level || 1) >= 3) return prev;
        return prev.map((s, i) => (i === idx ? { ...s, level: Math.min(3, s.level + 1) } : s));
      });
      scheduleSave();
    },
    [scheduleSave],
  );

  /** 上移整个章节块（当前小节 + 其全部子标题），只能在其父级块内部与同级块交换，不可移出父块 */
  const moveSectionUp = useCallback(
    (sid: string) => {
      setSectionsSynced((prev) => {
        const idx = prev.findIndex((s) => s.id === sid);
        if (idx <= 0) return prev;
        const level = prev[idx].level;
        let end = idx + 1;
        while (end < prev.length && prev[end].level > level) end++;
        let p = idx - 1;
        while (p >= 0 && prev[p].level > level) p--; // 前一个块的起点
        // 前一个块必须是同级（level 相等）才可交换；是父级/更高级（level 更小）则禁止移出父块
        if (p < 0 || prev[p].level !== level) return prev;
        const block = prev.slice(idx, end);
        return [...prev.slice(0, p), ...block, ...prev.slice(p, idx), ...prev.slice(end)];
      });
      scheduleSave();
    },
    [scheduleSave],
  );

  /** 下移整个章节块（当前小节 + 其全部子标题），只能在其父级块内部与同级块交换，不可移出父块 */
  const moveSectionDown = useCallback(
    (sid: string) => {
      setSectionsSynced((prev) => {
        const idx = prev.findIndex((s) => s.id === sid);
        if (idx < 0) return prev;
        const level = prev[idx].level;
        let end = idx + 1;
        while (end < prev.length && prev[end].level > level) end++;
        // 下一个块必须是同级（level 相等）才可移动；是父级/更高级（level 更小）则禁止移出父块
        if (end >= prev.length || prev[end].level !== level) return prev;
        let nextEnd = end + 1;
        while (nextEnd < prev.length && prev[nextEnd].level > level) nextEnd++; // 下一个块的结束
        const block = prev.slice(idx, end);
        return [...prev.slice(0, idx), ...prev.slice(end, nextEnd), ...block, ...prev.slice(nextEnd)];
      });
      scheduleSave();
    },
    [scheduleSave],
  );

  // ---------- 按节 AI 生成 ----------

  const genSection = useCallback(
    async (sid: string) => {
      if (!activeId || generatingId) return;
      const sec = sectionsRef.current.find((s) => s.id === sid);
      if (!sec) return;
      if (!(sec.title || "").trim() && !(sec.notes || "").trim()) {
        setError("请先填写该小节的标题或写作思路，再生成正文");
        return;
      }
      abortGen();
      await flushSave();
      setGeneratingId(sid);
      setRightMode("preview");
      const ctrl = new AbortController();
      genRef.current = ctrl;
      try {
        await generateDraftSection(
          activeId,
          sid,
          { library_id: libId === "" ? null : libId },
          (ev) => {
            switch (ev.type) {
              case "sources":
                // 检索结果直接随小节保存（生成采用已保存列表）
                updateSection(sid, { sources: ev.sources });
                break;
              case "delta":
                setSectionsSynced((prev) =>
                  prev.map((s) => (s.id === sid ? { ...s, result: s.result + ev.text } : s)),
                );
                break;
              case "done": {
                const fresh = ev.sections.find((x) => x.id === sid);
                setSectionsSynced((prev) =>
                  fresh ? prev.map((s) => (s.id === sid ? { ...s, result: fresh.result } : s)) : prev,
                );
                setDrafts((prev) => prev.map((d) => (d.id === activeId ? { ...d, sections: ev.sections } : d)));
                break;
              }
              case "error":
                setError(ev.message);
                break;
            }
          },
          ctrl.signal,
        );
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
        setError(e instanceof ApiError ? e.message : "生成失败");
      } finally {
        if (genRef.current === ctrl) {
          genRef.current = null;
          setGeneratingId(null);
        }
      }
    },
    [activeId, generatingId, libId, flushSave, abortGen],
  );

  // ---------- 独立检索（不生成正文，结果随小节保存，可再图谱调整） ----------

  /** 小节实际生效的检索库 id（节级 > 稿件级），无则返回 null */
  const effectiveLibId = useCallback(
    (s: DraftSection): number | null => {
      if (s.library_id === -1) return null;
      if (s.library_id != null) return s.library_id;
      return libId === "" ? null : Number(libId);
    },
    [libId],
  );

  const searchSection = useCallback(
    async (sid: string) => {
      if (!activeId || searchingId) return;
      const sec = sectionsRef.current.find((s) => s.id === sid);
      if (!sec) return;
      if (!(sec.title || "").trim() && !(sec.notes || "").trim()) {
        setError("请先填写该小节的标题或写作思路，再执行检索");
        return;
      }
      if (effectiveLibId(sec) == null) {
        setError("该小节未挂载知识库，无法检索（可在会话信息或小节下拉中选择）");
        return;
      }
      setSearchingId(sid);
      try {
        await flushSave();
        const res = await searchDraftSection(activeId, sid, {
          library_id: libId === "" ? null : libId,
        });
        updateSection(sid, { sources: res.sources });
        await flushSave(); // 检索结果立即落库，之后生成直接采用
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "检索失败");
      } finally {
        setSearchingId(null);
      }
    },
    [activeId, searchingId, libId, flushSave, effectiveLibId],
  );

  // ---------- 提示词预览（展示生成时将发送给 AI 的完整提示词，与真实生成一致） ----------

  const openPromptPreview = useCallback(
    async (s: DraftSection) => {
      if (!activeId) return;
      setPromptPreview({ section: s, loading: true, data: null, error: "" });
      try {
        const libId = effectiveLibId(s);
        const res = await previewDraftSectionPrompt(activeId, s.id, { library_id: libId });
        setPromptPreview({ section: s, loading: false, data: res, error: "" });
      } catch (e) {
        setPromptPreview((prev) =>
          prev
            ? { ...prev, loading: false, error: e instanceof ApiError ? e.message : "提示词预览失败" }
            : prev,
        );
      }
    },
    [activeId, effectiveLibId],
  );

  // ---------- 左侧检索行：小节级挂载库下拉 + 所属过滤（chips） ----------

  /** 小节级挂载库下拉（左侧检索行使用，右侧仅保留生成按钮） */
  const renderLibSelect = (s: DraftSection) => (
    <select
      value={s.library_id === -1 ? "none" : s.library_id ?? ""}
      onChange={(e) => {
        const v = e.target.value;
        updateSection(s.id, {
          library_id: v === "" ? null : v === "none" ? -1 : Number(v),
        });
      }}
      onClick={(e) => e.stopPropagation()}
      title="该节生成时检索的知识库；「跟随稿件」沿用会话信息中的挂载库"
      className="shrink-0 max-w-[110px] rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-500 outline-none focus:border-accent"
    >
      <option value="">
        跟随稿件{draftLib ? `（${draftLib.name}）` : "（未挂库）"}
      </option>
      <option value="none">不挂库（不检索）</option>
      {libraries.map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))}
    </select>
  );

  /** 小节级「检索所属」（块 section）多选 chips，空列表=全选 */
  const renderBelongingChips = (s: DraftSection) => {
    const secLib = s.library_id === -1 ? null : s.library_id ?? (libId !== "" ? Number(libId) : null);
    const libBelongings = secLib ? (belongingsByLibrary[secLib] ?? []) : [];
    if (!secLib || libBelongings.length === 0) {
      return (
        <span className="text-[11px] text-slate-300">
          {secLib ? "（该库暂无所属章节信息）" : "（未挂库，无所属可过滤）"}
        </span>
      );
    }
    const selected: string[] | null = s.belongings && s.belongings.length > 0 ? s.belongings : null; // null=全选
    const allNames = libBelongings.map((t) => t.name);
    const toggleBelonging = (name: string) => {
      if (!selected) {
        // 全选态下点选：进入部分选择（仅排除该项）
        updateSection(s.id, { belongings: allNames.filter((n) => n !== name) });
      } else {
        const has = selected.includes(name);
        const next = has ? selected.filter((n) => n !== name) : [...selected, name];
        // 全部选齐时回到全选态（存空列表=不限制）
        updateSection(s.id, { belongings: next.length >= allNames.length ? [] : next });
      }
    };
    return (
      <>
        <button
          onClick={() => updateSection(s.id, { belongings: [] })}
          title="不限制所属，检索该库所有分块"
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
            selected
              ? "border-slate-200 text-slate-400 hover:border-accent hover:text-accent"
              : "border-accent bg-accent text-white"
          }`}
        >
          全选
        </button>
        {libBelongings.map((t) => {
          const active = !selected || selected.includes(t.name);
          return (
            <button
              key={t.name}
              onClick={() => toggleBelonging(t.name)}
              title={`${t.name}（${t.count} 个分块）`}
              className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                active
                  ? "border-accent bg-accent text-white"
                  : "border-slate-200 bg-white text-slate-400 hover:border-slate-300"
              }`}
            >
              {t.name}
            </button>
          );
        })}
      </>
    );
  };

  // ---------- 检索引用详情弹窗 ----------

  const openSourceDetail = useCallback(
    async (section: DraftSection, source: ChatSource) => {
      const lib = effectiveLibId(section);
      setSourceDetail({
        section,
        source,
        detail: null,
        loading: lib != null,
      });
      if (lib == null) return; // 无库时仅展示已保存摘要信息
      try {
        const g = await getLibraryGraph(lib, 1, [source.chunk_id]);
        const node = g.nodes.find((n) => n.id === `chunk-${source.chunk_id}`);
        const meta = node?.meta ?? {};
        setSourceDetail({
          section,
          source,
          detail: {
            content: typeof meta.content === "string" ? meta.content : "",
            section: (meta.section as string | null) ?? source.section ?? null,
            source: (meta.source as string | null) ?? null,
            seq: (meta.seq as number | null) ?? null,
            token_count: (meta.token_count as number | null) ?? null,
            page_index: (meta.page_index as number | null) ?? null,
            char_start: (meta.char_start as number | null) ?? null,
            char_end: (meta.char_end as number | null) ?? null,
            document_title: source.document_title ?? `文档 ${source.document_id}`,
            document_id: source.document_id,
            score: source.score ?? 0,
            reranked: !!source.reranked,
          },
          loading: false,
        });
      } catch {
        setSourceDetail((prev) => (prev ? { ...prev, loading: false } : prev));
      }
    },
    [effectiveLibId],
  );

  // ---------- 图谱调整弹窗（全库图谱 + 命中高亮 + 手动增减节点） ----------

  const openGraphAdjust = useCallback(
    async (s: DraftSection) => {
      const lib = effectiveLibId(s);
      if (lib == null) {
        setError("该小节未挂载知识库，无法打开图谱调整");
        return;
      }
      const selected = new Set<string>(
        (s.sources ?? []).map((src) => `chunk-${src.chunk_id}`),
      );
      const scores = new Map<number, number>(
        (s.sources ?? [])
          .filter((src) => typeof src.score === "number")
          .map((src) => [src.chunk_id, src.score]),
      );
      setGraphAdjust({
        sectionId: s.id,
        libId: lib,
        graph: null,
        selected,
        scores,
        sectionFilters: new Set<string>(),
        loading: true,
      });
      try {
        const g = await getLibraryGraph(lib, 500);
        setGraphAdjust((prev) =>
          prev && prev.sectionId === s.id ? { ...prev, graph: g, loading: false } : prev,
        );
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "图谱加载失败");
        setGraphAdjust((prev) => (prev ? { ...prev, loading: false } : prev));
      }
    },
    [effectiveLibId],
  );

  /** 保存图谱调整结果：按选中节点重建该节 sources 并落库 */
  const applyGraphAdjust = useCallback(async () => {
    if (!graphAdjust) return;
    const cur = sectionsRef.current.find((s) => s.id === graphAdjust.sectionId);
    if (!cur) return;
    const oldById = new Map(
      (cur.sources ?? []).map((src) => [src.chunk_id, src] as const),
    );
    const chunks = (graphAdjust.graph?.nodes ?? []).filter(
      (n): n is GraphNode & { type: "chunk" } => n.type === "chunk",
    );
    const docTitleOf = (documentId: number): string => {
      const doc = graphAdjust.graph?.nodes.find((nd) => nd.id === `doc-${documentId}`);
      const fn = doc?.meta?.filename;
      return (typeof fn === "string" && fn) || doc?.label || `文档 ${documentId}`;
    };
    const news: ChatSource[] = [];
    for (const n of chunks) {
      if (!graphAdjust.selected.has(n.id)) continue;
      const cid = n.meta?.chunk_id as number;
      if (cid == null) continue;
      const old = oldById.get(cid);
      const meta = n.meta as Record<string, unknown>;
      if (old) {
        news.push(old); // 保留原检索分/片段
      } else {
        const content = typeof meta.content === "string" ? meta.content : "";
        const documentId = (meta.document_id as number) ?? 0;
        news.push({
          chunk_id: cid,
          document_id: documentId,
          document_title: docTitleOf(documentId),
          page_index: (meta.page_index as number | null) ?? null,
          section: (meta.section as string | null) ?? null,
          score: 0,
          snippet: content.slice(0, 180),
          content,
          reranked: false,
        });
      }
    }
    updateSection(graphAdjust.sectionId, { sources: news });
    await flushSave();
    setGraphAdjust(null);
  }, [graphAdjust, flushSave, updateSection]);

  // 图谱调整弹窗：当前库图谱中全部 chunk 的所属 section 选项（去重排序），用于列表筛选
  const graphChunkSections = useMemo(() => {
    const set = new Set<string>();
    for (const n of graphAdjust?.graph?.nodes ?? []) {
      if (n.type !== "chunk") continue;
      const sec = n.meta?.section;
      if (typeof sec === "string" && sec.trim() !== "") set.add(sec.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [graphAdjust?.graph]);

  // 图谱调整弹窗：按 section 筛选后的可见节点/边，左侧图谱与右侧列表共用
  const graphVisible = useMemo(() => {
    const graph = graphAdjust?.graph;
    if (!graph || graphAdjust.sectionFilters.size === 0) {
      return { chunkIds: null as Set<string> | null, nodes: graph?.nodes ?? [], edges: graph?.edges ?? [] };
    }
    const chunkIds = new Set<string>();
    for (const n of graph.nodes) {
      if (n.type !== "chunk") continue;
      const sec = n.meta?.section;
      if (typeof sec === "string" && graphAdjust.sectionFilters.has(sec)) chunkIds.add(n.id);
    }
    // 仅保留与可见 chunk 关联的 doc 节点
    const docIds = new Set<string>();
    for (const e of graph.edges) {
      const a = e.source, b = e.target;
      if (chunkIds.has(a) || chunkIds.has(b)) {
        const docEnd = a.startsWith("doc-") ? a : b;
        docIds.add(docEnd);
      }
    }
    const nodes = graph.nodes.filter((n) => (n.type === "chunk" ? chunkIds.has(n.id) : docIds.has(n.id)));
    const edges = graph.edges.filter((e) => chunkIds.has(e.source) || chunkIds.has(e.target));
    return { chunkIds, nodes, edges };
  }, [graphAdjust?.graph, graphAdjust?.sectionFilters]);

  // 图谱调整弹窗：section 筛选按钮切换（空集 = 全选）
  const toggleGraphSectionFilter = useCallback((name: string) => {
    setGraphAdjust((prev) => {
      if (!prev) return prev;
      const next = new Set(prev.sectionFilters);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return { ...prev, sectionFilters: next };
    });
  }, []);

  // ---------- 复制全文（按大纲拼接） ----------

  const copyFull = useCallback(async () => {
    const parts = buildFullText(docTitle, sectionsRef.current);
    if (!parts) return;
    try {
      await navigator.clipboard.writeText(parts);
      setSaveState("saved");
    } catch {
      /* clipboard 不可用时忽略 */
    }
  }, [docTitle]);

  // ---------- 全文预览（按大纲拼接所有标题 + 正文） ----------

  const fullText = useMemo(() => buildFullText(docTitle, sections), [docTitle, sections]);

  // ---------- 导出 Markdown（拼接全文 → 生成 .md 文件直接下载，两端通用） ----------

  const [mdExporting, setMdExporting] = useState(false);

  const exportMarkdown = useCallback(() => {
    const parts = buildFullText(docTitle, sectionsRef.current);
    if (!parts) {
      setError("暂无内容可导出，请先生成正文");
      return;
    }
    const safeName =
      (docTitle.trim() || title.trim() || "论文")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .trim()
        .slice(0, 80) || "论文";
    const blob = new Blob([parts], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMdExporting(true);
    setTimeout(() => setMdExporting(false), 1200);
  }, [docTitle, title]);

  // ---------- 文档正式标题（论文题目，编辑区顶部输入，防抖保存；与稿件名相互独立） ----------

  const docTitleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const updateDocTitle = useCallback(
    (v: string) => {
      setDocTitle(v);
      if (!activeId) return;
      if (docTitleTimer.current) clearTimeout(docTitleTimer.current);
      docTitleTimer.current = setTimeout(async () => {
        try {
          const updated = await updateDraft(activeId, { doc_title: v.trim() || "" });
          setDrafts((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
        } catch (e) {
          setError(e instanceof ApiError ? e.message : "保存论文标题失败");
        }
      }, 400);
    },
    [activeId],
  );

  // ---------- 手动保存（顶栏「保存」按钮）：立即落库当前全部可记录状态 ----------

  const saveAll = useCallback(async () => {
    if (!activeId) return;
    setSaveState("saving");
    // 1. 文档正式标题：取消防抖，立即保存（updateDraft 只改元信息，不覆盖小节树）
    if (docTitleTimer.current) {
      clearTimeout(docTitleTimer.current);
      docTitleTimer.current = null;
    }
    try {
      const updated = await updateDraft(activeId, { doc_title: docTitle.trim() || "" });
      setDrafts((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "保存论文标题失败");
    }
    // 2. 小节整树（各节标题 / 写作思路 / 正文 / 检索依据 / 上下文关联 / 所属过滤 / 节级挂载库等）
    await flushSave();
  }, [activeId, docTitle, flushSave]);

  // ---------- 稿件会话信息弹窗 ----------

  const openDetail = useCallback((d: Draft) => {
    setDetailDraft(d);
    setDetailTitle(d.title);
    setDetailLibId(d.library_id ?? "");
    setDetailSystem(d.system_prompt || "");
    setDelDraftConfirm(false);
    // 稿件未自定义系统提示词时，展示默认提示词（即实际生效的写作指令），而非占位符
    if (!d.system_prompt) {
      getWriteSystemPrompt()
        .then((res) => {
          setDetailSystem((cur) => (cur === "" ? res.system_prompt : cur));
        })
        .catch(() => {
          /* 拉取失败保持空值，不阻塞弹窗 */
        });
    }
  }, []);

  const saveDetail = useCallback(async () => {
    if (!detailDraft) return;
    setSavingDetail(true);
    try {
      const updated = await updateDraft(detailDraft.id, {
        title: detailTitle.trim() || undefined,
        library_id: detailLibId === "" ? null : detailLibId,
        system_prompt: detailSystem.trim(),
      });
      setDrafts((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      if (activeId === updated.id) {
        setTitle(updated.title);
        setLibId(updated.library_id ?? "");
      }
      setDetailDraft(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "保存失败");
    } finally {
      setSavingDetail(false);
    }
  }, [detailDraft, detailTitle, detailLibId, detailSystem, activeId]);

  const deleteDetailDraft = useCallback(async () => {
    if (!detailDraft) return;
    setSavingDetail(true);
    try {
      await deleteDraft(detailDraft.id);
      const rest = drafts.filter((d) => d.id !== detailDraft.id);
      setDrafts(rest);
      if (activeId === detailDraft.id) {
        abortGen();
        const next = rest[0] ?? null;
        setActiveId(next?.id ?? null);
        setTitle(next?.title ?? "");
        setLibId(next?.library_id ?? "");
        setSectionsSynced(next ? normalizeSections(next) : []);
      }
      setDetailDraft(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "删除失败");
    } finally {
      setSavingDetail(false);
    }
  }, [detailDraft, drafts, activeId, abortGen]);

  const saveLabel =
    saveState === "saving" ? "保存中…" : saveState === "saved" ? "已保存" : saveState === "error" ? "保存失败" : "";

  return (
    <div className="flex h-[calc(100vh-7rem)] gap-4 overflow-hidden">
      {/* 左侧：稿件列表（与文献库知识库列表一致） */}
      <aside className="flex w-64 shrink-0 flex-col rounded-xl bg-white p-4 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold text-slate-800">稿件</h2>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {drafts.map((d) => (
            <div
              key={d.id}
              className={`group flex items-center rounded-lg px-3 py-2 text-sm transition ${
                d.id === activeId ? "bg-indigo-50" : "hover:bg-slate-50"
              }`}
            >
              <button onClick={() => openDraft(d.id)} title={d.title} className="min-w-0 flex-1 text-left">
                <span
                  className={`block truncate ${d.id === activeId ? "font-medium text-accent" : "text-slate-700"}`}
                >
                  {d.title}
                </span>
                <span className="block truncate text-[11px] text-slate-400">
                  {d.library_name ?? "未挂载库"} · {fmtTime(d.updated_at)}
                </span>
              </button>
              <button
                onClick={() => openDetail(d)}
                title="稿件会话信息（标题、挂载库、系统提示词）"
                className="ml-1 hidden shrink-0 rounded-md px-1.5 py-0.5 text-xs text-slate-400 transition hover:bg-slate-100 hover:text-accent group-hover:block"
              >
                ⓘ
              </button>
            </div>
          ))}
          {drafts.length === 0 && (
            <p className="px-3 py-8 text-center text-xs text-slate-400">还没有稿件，在下方输入标题新建</p>
          )}
        </div>
        <div className="mt-4 flex gap-2 border-t border-slate-100 pt-4">
          <input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void newDraft();
            }}
            placeholder="新稿件标题…"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm outline-none focus:border-accent"
          />
          <button
            onClick={newDraft}
            className="shrink-0 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white transition hover:bg-accent-hover"
          >
            新建
          </button>
        </div>
      </aside>

      {/* 右侧：大纲编辑区 */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-white shadow-sm">
        {error && <div className="mx-3 mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</div>}

        {!active ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-xl font-bold text-accent">
              写
            </div>
            <h2 className="text-base font-semibold text-slate-700">开始 AI 辅助写作</h2>
            <p className="max-w-sm text-xs leading-relaxed text-slate-400">
              新建或打开一份稿件：左侧从大标题开始搭建各级小标题并撰写写作思路，
              右侧按小节独立生成正文，全文结构与思路保持一致。
            </p>
          </div>
        ) : (
          <>
            {/* 顶栏：稿件信息 / 预览切换 / 复制全文 / 保存状态 */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-2.5">
              <span className="min-w-0 truncate text-sm font-semibold text-slate-700" title={title}>
                {title}
              </span>
              <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">
                {active.library_name ?? "未挂载库"}
              </span>
              <button
                onClick={() => openDetail(active)}
                className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-accent transition hover:bg-indigo-50"
                title="编辑稿件会话信息（标题、挂载库、系统提示词）"
              >
                会话信息
              </button>
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  onClick={() => setRightMode("preview")}
                  className={`rounded-md px-2 py-1 text-[11px] transition ${
                    rightMode === "preview" ? "bg-indigo-50 text-accent" : "text-slate-400 hover:text-slate-600"
                  }`}
                >
                  预览
                </button>
                <button
                  onClick={() => setRightMode("edit")}
                  className={`rounded-md px-2 py-1 text-[11px] transition ${
                    rightMode === "edit" ? "bg-indigo-50 text-accent" : "text-slate-400 hover:text-slate-600"
                  }`}
                >
                  编辑
                </button>
                <button
                  onClick={() => setRightMode("full")}
                  className={`rounded-md px-2 py-1 text-[11px] transition ${
                    rightMode === "full" ? "bg-indigo-50 text-accent" : "text-slate-400 hover:text-slate-600"
                  }`}
                  title="将所有标题与小节正文在一个视图中完整展示"
                >
                  全文预览
                </button>
                <button
                  onClick={copyFull}
                  className="rounded-md px-2 py-1 text-[11px] text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                  title="按大纲拼接所有已生成小节并复制"
                >
                  复制全文
                </button>
                <button
                  onClick={exportMarkdown}
                  disabled={mdExporting}
                  className="rounded-md border border-accent/30 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-accent transition hover:bg-indigo-100 disabled:opacity-50"
                  title="将文档正式标题与全部小节正文拼接为完整 Markdown 文档，下载 .md 文件"
                >
                  {mdExporting ? "导出中…" : "导出 Markdown"}
                </button>
                <button
                  onClick={saveAll}
                  disabled={saveState === "saving"}
                  className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-accent-hover disabled:opacity-50"
                  title="立即保存当前稿件全部内容（各节标题、写作思路、正文、检索依据、上下文关联及论文正式标题等）"
                >
                  {saveState === "saving" ? "保存中…" : "保存"}
                </button>
                <span className="ml-1 text-[11px] text-slate-400">{saveLabel}</span>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {/* 文档正式标题（论文题目）：定义整篇文档的标题，预览/复制全文时作为一级标题，并纳入 AI 生成的大纲；与稿件名相互独立 */}
              {rightMode !== "full" && (
                <div className="border-b border-slate-100 bg-white px-4 py-3">
                  <input
                    value={docTitle}
                    onChange={(e) => updateDocTitle(e.target.value)}
                    placeholder="论文正式标题（独立于稿件名，将作为全文一级标题并纳入 AI 大纲）…"
                    className="w-full rounded-lg border border-transparent px-2 py-1 text-lg font-semibold text-slate-800 outline-none transition placeholder:font-normal placeholder:text-slate-300 hover:border-slate-200 focus:border-accent"
                  />
                </div>
              )}
              {/* 全文预览：所有标题 + 正文按大纲顺序完整展示 */}
              {rightMode === "full" ? (
                <div className="bg-white">
                  {fullText ? (
                    <MarkdownView md={fullText} className="px-6 py-5" />
                  ) : (
                    <div className="flex h-full min-h-64 items-center justify-center px-6 text-center text-xs text-slate-300">
                      还没有正文内容，先在分栏视图撰写各小节
                    </div>
                  )}
                </div>
              ) : sections.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                  <p className="text-xs text-slate-400">
                    先在上方定义论文正式标题，再从添加一级标题开始搭建论文大纲
                  </p>
                  <button
                    onClick={() => {
                      setOutlinePrompt("");
                      setOutlineOpen(true);
                    }}
                    title="输入论文主题与主要内容，AI 自动生成各级标题框架与各节写作思路"
                    className="rounded-lg bg-indigo-50 px-4 py-2 text-xs font-medium text-accent transition hover:bg-indigo-100"
                  >
                    ✨ AI 生成框架
                  </button>
                  <button
                    onClick={() => addSection(null, false)}
                    className="rounded-lg border border-dashed border-slate-300 px-4 py-2 text-xs font-medium text-accent transition hover:border-accent hover:bg-indigo-50"
                  >
                    ＋ 添加一级标题
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {sections.map((s, i) => {
                    const isGen = generatingId === s.id;
                    const indent = (s.level - 1) * 24;
                    // 计算该小节所在块 [i, blockEnd) 及能否上下整体移动
                    const level = s.level;
                    let blockEnd = i + 1;
                    while (blockEnd < sections.length && sections[blockEnd].level > level) blockEnd++;
                    let p = i - 1;
                    while (p >= 0 && sections[p].level > level) p--;
                    // 仅同级块之间可交换（不可移出父块）
                    const canUp = p >= 0 && sections[p].level === level;
                    const canDown = blockEnd < sections.length && sections[blockEnd].level === level;
                    return (
                      <div key={s.id} className={`flex transition ${isGen ? "bg-indigo-50/40" : ""}`}>
                        {/* 左侧：标题 + 写作思路 */}
                        <div className="flex min-w-0 w-1/2 flex-col border-r border-slate-100">
                          <div
                            className="flex items-center gap-1 py-2 pr-2"
                            style={{ paddingLeft: 12 + indent }}
                          >
                            <input
                              value={s.title}
                              onChange={(e) => updateSection(s.id, { title: e.target.value })}
                              placeholder={`${"#".repeat(s.level)} 小节标题`}
                              spellCheck={false}
                              className={`min-w-0 flex-1 rounded border border-transparent px-1.5 py-0.5 text-sm font-medium text-slate-700 outline-none transition hover:border-slate-200 focus:border-accent ${
                                s.level === 1 ? "text-[15px]" : s.level === 2 ? "text-[13.5px]" : "text-xs"
                              }`}
                            />
                            <button
                              onClick={() => addSection(s.id, true)}
                              disabled={s.level >= 3}
                              title="在该小节下添加子标题"
                              className="shrink-0 rounded px-1 text-[11px] text-slate-400 transition hover:bg-indigo-50 hover:text-accent disabled:opacity-30"
                            >
                              ＋子
                            </button>
                            <button
                              onClick={() => addSection(s.id, false)}
                              title="在该小节后添加同级标题"
                              className="shrink-0 rounded px-1 text-[11px] text-slate-400 transition hover:bg-indigo-50 hover:text-accent"
                            >
                              ＋同级
                            </button>
                            <button
                              onClick={() => promoteSection(s.id)}
                              disabled={s.level <= 1}
                              title="提升该小节层级（连同其子标题一起提升一级）"
                              className="shrink-0 rounded px-1 text-[11px] text-slate-400 transition hover:bg-indigo-50 hover:text-accent disabled:opacity-30"
                            >
                              提级
                            </button>
                            <button
                              onClick={() => demoteSection(s.id)}
                              disabled={s.level >= 3}
                              title="降低该小节层级"
                              className="shrink-0 rounded px-1 text-[11px] text-slate-400 transition hover:bg-indigo-50 hover:text-accent disabled:opacity-30"
                            >
                              降级
                            </button>
                            <button
                              onClick={() => moveSectionUp(s.id)}
                              disabled={!canUp}
                              title="上移整个章节块（连同子标题）"
                              className="shrink-0 rounded px-1 text-[11px] text-slate-400 transition hover:bg-indigo-50 hover:text-accent disabled:opacity-30"
                            >
                              ↑
                            </button>
                            <button
                              onClick={() => moveSectionDown(s.id)}
                              disabled={!canDown}
                              title="下移整个章节块（连同子标题）"
                              className="shrink-0 rounded px-1 text-[11px] text-slate-400 transition hover:bg-indigo-50 hover:text-accent disabled:opacity-30"
                            >
                              ↓
                            </button>
                            <button
                              onClick={() => removeSection(s.id)}
                              title="删除该小节（含其子标题）"
                              className="shrink-0 rounded px-1 text-[11px] text-slate-300 transition hover:bg-red-50 hover:text-red-500"
                            >
                              ✕
                            </button>
                          </div>
                          <textarea
                            value={s.notes}
                            onChange={(e) => updateSection(s.id, { notes: e.target.value })}
                            placeholder="该小节的写作逻辑与内容思路…（AI 将据此生成正文）"
                            spellCheck={false}
                            style={{ marginLeft: 8 + indent, width: `calc(100% - ${24 + indent}px)` }}
                            className="mb-3 h-32 resize-y rounded-lg border border-slate-200 bg-slate-50/50 p-2.5 font-mono text-xs leading-relaxed text-slate-600 outline-none focus:border-accent"
                          />
                          {/* 上下文关联：与检索卡片一致的可折叠卡片（淡紫色），生成时其写作要点会注入本小节提示词 */}
                          <details
                            style={{ marginLeft: 8 + indent, width: `calc(100% - ${24 + indent}px)` }}
                            className="mb-3 rounded-lg border border-violet-200 bg-violet-50/60"
                          >
                            <summary className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-violet-700">
                              <span>上下文关联（{(s.relations || []).length}）</span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                <button
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    (e.currentTarget.closest("details") as HTMLDetailsElement).open = true;
                                    setRelationPickerId(s.id);
                                  }}
                                  disabled={!!generatingId}
                                  title="选择其它章节并描述与其关系，生成时其写作要点会注入本小节提示词"
                                  className="shrink-0 rounded-md border border-violet-300 bg-white/70 px-1.5 py-0.5 text-violet-600 transition hover:bg-violet-100 disabled:opacity-40"
                                >
                                  ＋ 添加关联章节
                                </button>
                              </span>
                            </summary>
                            {relationPickerId === s.id && (
                              <div className="max-h-40 overflow-auto border-t border-violet-200/60 px-2.5 py-1.5">
                                {sections.filter((x) => x.id !== s.id).length === 0 ? (
                                  <div className="py-1 text-[11px] text-violet-400">
                                    当前没有其它章节可选
                                  </div>
                                ) : (
                                  sections
                                    .filter((x) => x.id !== s.id)
                                    .map((o) => {
                                      const added = (s.relations || []).some(
                                        (r) => r.target_id === o.id,
                                      );
                                      return (
                                        <button
                                          key={o.id}
                                          onClick={() => toggleRelation(s.id, o.id)}
                                          className={`mr-1.5 mb-1.5 rounded-full border px-2 py-0.5 text-[11px] transition ${
                                            added
                                              ? "border-violet-400 bg-violet-200 text-violet-700"
                                              : "border-slate-200 bg-white text-slate-500 hover:border-violet-300"
                                          }`}
                                        >
                                          {o.title || "（未命名小节）"}
                                          {added ? " ✓" : ""}
                                        </button>
                                      );
                                    })
                                )}
                              </div>
                            )}
                            {(s.relations || []).length > 0 && (
                              <ul className="space-y-1.5 border-t border-violet-200/60 px-2.5 py-1.5 text-[11px]">
                                {(s.relations || []).map((rel) => {
                                  const t = sections.find((x) => x.id === rel.target_id);
                                  return (
                                    <li key={rel.target_id} className="flex items-start gap-1.5">
                                      <span className="shrink-0 font-medium text-violet-700">
                                        《{t ? t.title || "未命名小节" : "已删除章节"}》
                                      </span>
                                      <input
                                        value={rel.note || ""}
                                        onChange={(e) =>
                                          updateRelationNote(s.id, rel.target_id, e.target.value)
                                        }
                                        placeholder="描述与该章节的关系（如：本节扩展其提出的定义）"
                                        spellCheck={false}
                                        className="min-w-0 flex-1 rounded border border-violet-200 bg-white/80 px-1.5 py-0.5 text-[11px] text-slate-600 outline-none focus:border-violet-400"
                                      />
                                      <button
                                        onClick={() => removeRelation(s.id, rel.target_id)}
                                        title="移除关联"
                                        className="shrink-0 rounded px-1 text-violet-400 hover:text-red-500"
                                      >
                                        ✕
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </details>
                          {s.sources?.length ? (
                            <details
                              style={{ marginLeft: 8 + indent, width: `calc(100% - ${24 + indent}px)` }}
                              className="mb-3 rounded-lg border border-sky-200 bg-sky-50/60"
                            >
                              <summary className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-sky-700">
                                <span>检索依据（{s.sources.length}）</span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  {renderLibSelect(s)}
                                  <button
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      (e.currentTarget.closest("details") as HTMLDetailsElement).open = true;
                                      searchSection(s.id);
                                    }}
                                    disabled={!!searchingId || !!generatingId}
                                    title="仅执行检索并保存结果列表（不生成正文），可随后图谱调整"
                                    className="shrink-0 rounded-md border border-sky-300 bg-white/70 px-1.5 py-0.5 text-sky-600 transition hover:bg-sky-100 disabled:opacity-40"
                                  >
                                    {searchingId === s.id ? "检索中…" : "检索"}
                                  </button>
                                  <button
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      openGraphAdjust(s);
                                    }}
                                    title="在图谱上手动增减检索用节点"
                                    className="shrink-0 rounded-md border border-sky-300 bg-white/70 px-1.5 py-0.5 text-sky-600 transition hover:bg-sky-100"
                                  >
                                    图谱调整
                                  </button>
                                </span>
                              </summary>
                              <div className="flex flex-wrap items-center gap-1.5 border-t border-sky-200/60 px-2.5 py-1.5">
                                <span className="shrink-0 text-[11px] text-sky-600/80">检索所属</span>
                                {renderBelongingChips(s)}
                              </div>
                              <ul className="space-y-1.5 px-2.5 pb-2 text-[11px] leading-relaxed text-slate-500">
                                {s.sources.map((src, i) => (
                                  <li key={src.chunk_id} className="flex gap-1">
                                    <span className="shrink-0 text-sky-600">[{i + 1}]</span>
                                    <span className="min-w-0">
                                      <span className="text-slate-600">
                                        {src.document_title ?? `文档 ${src.document_id}`}
                                      </span>
                                      {src.page_index != null ? (
                                        <span className="text-slate-400"> · 第 {src.page_index + 1} 页</span>
                                      ) : null}
                                      {src.score != null && src.score > 0 ? (
                                        <span className="text-slate-400"> · 分 {src.score.toFixed(3)}</span>
                                      ) : null}
                                      <span>：{src.snippet}</span>
                                      <button
                                        onClick={() => openSourceDetail(s, src)}
                                        className="ml-1 text-sky-600 underline decoration-dotted underline-offset-2 hover:text-sky-700"
                                      >
                                        详情
                                      </button>
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </details>
                          ) : (
                            <details
                              style={{ marginLeft: 8 + indent, width: `calc(100% - ${24 + indent}px)` }}
                              className="mb-3 rounded-lg border border-sky-200 bg-sky-50/60 text-[11px] text-slate-500"
                            >
                              <summary className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 font-medium text-sky-700">
                                <span>暂无检索依据</span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  {renderLibSelect(s)}
                                  <button
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      (e.currentTarget.closest("details") as HTMLDetailsElement).open = true;
                                      searchSection(s.id);
                                    }}
                                    disabled={!!searchingId || !!generatingId}
                                    title="仅执行检索并保存结果列表（不生成正文），可随后图谱调整"
                                    className="shrink-0 rounded-md border border-sky-300 bg-white/70 px-1.5 py-0.5 text-sky-600 transition hover:bg-sky-100 disabled:opacity-40"
                                  >
                                    {searchingId === s.id ? "检索中…" : "检索"}
                                  </button>
                                  <button
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      (e.currentTarget.closest("details") as HTMLDetailsElement).open = true;
                                      openGraphAdjust(s);
                                    }}
                                    title="在图谱上手动选择检索用节点"
                                    className="shrink-0 rounded-md border border-sky-300 bg-white/70 px-1.5 py-0.5 text-sky-600 transition hover:bg-sky-100"
                                  >
                                    图谱
                                  </button>
                                </span>
                              </summary>
                              <div className="flex flex-wrap items-center gap-1.5 border-t border-sky-200 px-2.5 py-1.5">
                                <span className="shrink-0 text-[11px] text-sky-600/80">检索所属</span>
                                {renderBelongingChips(s)}
                              </div>
                            </details>
                          )}
                        </div>

                        {/* 右侧：标题（跟随左侧）+ 生成正文 */}
                        <div className="flex min-w-0 w-1/2 flex-col">
                          <div className="flex items-center gap-2 px-3 py-2">
                            <span
                              className={`min-w-0 flex-1 truncate text-sm font-medium ${
                                s.level === 1 ? "text-[15px]" : s.level === 2 ? "text-[13.5px]" : "text-xs"
                              } ${isGen ? "text-accent" : "text-slate-700"}`}
                              title={s.title}
                            >
                              {s.title || "（未命名小节）"}
                            </span>
                            <button
                              onClick={() => openPromptPreview(s)}
                              disabled={!!generatingId}
                              title="预览生成时将发送给 AI 的完整提示词（含全文大纲、关联小节、检索资料与格式要求）"
                              className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:bg-indigo-50 hover:text-accent disabled:opacity-40"
                            >
                              提示词
                            </button>
                            <button
                              onClick={() => genSection(s.id)}
                              disabled={!!generatingId}
                              className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-40 ${
                                isGen
                                  ? "cursor-wait bg-indigo-100 text-accent"
                                  : "bg-indigo-50 text-accent hover:bg-indigo-100"
                              }`}
                            >
                              {isGen ? "生成中…" : "生成"}
                            </button>
                          </div>
                          {rightMode === "preview" ? (
                            <div className="min-h-32 flex-1 overflow-x-auto border-t border-slate-100 bg-white">
                              {s.result ? (
                                <MarkdownView md={stripDupHeading(s.result, s.title)} className="px-4 py-3" />
                              ) : (
                                <div
                                  className={`flex h-full min-h-32 items-center justify-center text-xs text-slate-300 ${
                                    isGen ? "animate-pulse" : ""
                                  }`}
                                >
                                  {isGen ? "正在生成本节正文…" : "点击「生成」独立填充本节正文"}
                                </div>
                              )}
                            </div>
                          ) : (
                            <textarea
                              value={s.result}
                              onChange={(e) => updateSection(s.id, { result: e.target.value })}
                              placeholder="AI 生成的该节正文，也可手动编辑…"
                              spellCheck={false}
                              className="min-h-32 flex-1 resize-none border-t border-slate-100 bg-transparent p-3 font-mono text-xs leading-relaxed text-slate-700 outline-none"
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 底部：添加一级标题（全文预览模式下隐藏） */}
            {rightMode !== "full" && sections.length > 0 && (
              <div className="border-t border-slate-100 px-3 py-2">
                <button
                  onClick={() => addSection(null, false)}
                  className="rounded-lg border border-dashed border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-500 transition hover:border-accent hover:text-accent"
                >
                  ＋ 添加一级标题
                </button>
              </div>
            )}

          </>
        )}
      </section>

      {/* 图谱调整弹窗：全库图谱 + 命中高亮 + 手动增减节点 */}
      {graphAdjust != null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="flex h-[86vh] w-full max-w-6xl flex-col rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
              <h2 className="text-sm font-semibold text-slate-800">
                图谱调整
                <span className="ml-2 text-xs font-normal text-slate-400">
                  命中 {graphAdjust.selected.size} / {graphAdjust.graph?.nodes.filter((n) => n.type === "chunk").length ?? "…"} 个分块
                </span>
              </h2>
              <button
                onClick={() => setGraphAdjust(null)}
                className="rounded-lg px-2 py-1 text-xs text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              >
                关闭
              </button>
            </div>
            <div className="min-h-0 flex-1">
              {graphAdjust.loading || !graphAdjust.graph ? (
                <div className="flex h-full items-center justify-center text-sm text-slate-400">
                  加载图谱…
                </div>
              ) : (
                <div className="flex h-full">
                  {/* 图谱视图：蓝色为命中的分块，点击节点增减；随 section 筛选同步渲染 */}
                  <div className="relative h-full w-3/5 border-r border-slate-100">
                    <KnowledgeGraph
                      nodes={graphVisible.nodes}
                      edges={graphVisible.edges}
                      highlightIds={graphAdjust.selected}
                      onSelect={(n) => {
                        if (n.type !== "chunk") return;
                        const cid = n.meta?.chunk_id as number | undefined;
                        if (cid == null) return;
                        setGraphAdjust((prev) => {
                          if (!prev) return prev;
                          const sel = new Set(prev.selected);
                          const id = `chunk-${cid}`;
                          if (sel.has(id)) sel.delete(id);
                          else sel.add(id);
                          return { ...prev, selected: sel };
                        });
                      }}
                    />
                    <span className="pointer-events-none absolute left-3 top-2 rounded-md bg-white/90 px-2 py-1 text-[10px] text-slate-500 shadow-sm">
                      点击分块节点：选中 / 取消选中
                    </span>
                  </div>
                  {/* 列表视图：勾选增减 */}
                  <div className="w-2/5 overflow-y-auto p-3">
                    <p className="mb-2 text-[11px] text-slate-400">
                      命中节点已高亮，可勾选/取消；新增节点保存后作为该节检索依据
                    </p>
                    {/* 所属 section 多选筛选：小按钮切换，空集 = 全部 */}
                    <div className="mb-2 flex flex-wrap items-center gap-1.5">
                      <button
                        onClick={() =>
                          setGraphAdjust((prev) =>
                            prev ? { ...prev, sectionFilters: new Set<string>() } : prev,
                          )
                        }
                        title="不限制所属，显示所有分块"
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                          graphAdjust.sectionFilters.size === 0
                            ? "border-accent bg-accent text-white"
                            : "border-slate-200 text-slate-400 hover:border-accent hover:text-accent"
                        }`}
                      >
                        全选
                      </button>
                      {graphChunkSections.map((sec) => {
                        const count = graphAdjust.graph?.nodes.filter(
                          (n) => n.type === "chunk" && n.meta?.section === sec,
                        ).length;
                        const active =
                          graphAdjust.sectionFilters.size === 0 || graphAdjust.sectionFilters.has(sec);
                        return (
                          <button
                            key={sec}
                            onClick={() => toggleGraphSectionFilter(sec)}
                            title={`${sec}（${count} 个分块）`}
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                              active
                                ? "border-accent bg-accent text-white"
                                : "border-slate-200 bg-white text-slate-400 hover:border-slate-300"
                            }`}
                          >
                            {sec}
                          </button>
                        );
                      })}
                    </div>
                    <ul className="space-y-1.5">
                      {graphVisible.nodes
                        .filter((n) => n.type === "chunk")
                        .sort((a, b) => {
                          // 按检索分数从高到低排序，无分数的块排最后（保持原顺序）
                          const sa = graphAdjust.scores.get((a.meta?.chunk_id as number) ?? -1) ?? -Infinity;
                          const sb = graphAdjust.scores.get((b.meta?.chunk_id as number) ?? -1) ?? -Infinity;
                          return sb - sa;
                        })
                        .map((n) => {
                          const cid = n.meta?.chunk_id as number;
                          const docId = n.meta?.document_id as number;
                          const doc = graphAdjust.graph?.nodes.find((d) => d.id === `doc-${docId}`);
                          const title = n.meta?.section as string | null;
                          const content = n.meta?.content as string | undefined;
                          const page = n.meta?.page_index as number | null | undefined;
                          const score = graphAdjust.scores.get(cid);
                          const checked = graphAdjust.selected.has(`chunk-${cid}`);
                          return (
                            <li
                              key={n.id}
                              className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2 py-1.5 transition ${
                                checked
                                  ? "border-accent bg-indigo-50"
                                  : "border-slate-100 bg-white hover:border-slate-200"
                              }`}
                              onClick={() =>
                                setGraphAdjust((prev) => {
                                  if (!prev) return prev;
                                  const sel = new Set(prev.selected);
                                  if (sel.has(n.id)) sel.delete(n.id);
                                  else sel.add(n.id);
                                  return { ...prev, selected: sel };
                                })
                              }
                            >
                              <input type="checkbox" checked={checked} readOnly className="mt-0.5 shrink-0" />
                              <span className="min-w-0 text-[11px] leading-snug text-slate-600">
                                <span className="block truncate font-medium text-slate-700">
                                  {doc?.label || `文档 ${docId}`}
                                </span>
                                {title ? <span className="block truncate text-slate-400">所属：{title}</span> : null}
                                <span className="block text-slate-400">
                                  第 {(page ?? 0) + 1} 页 · {content?.length ?? 0} 字
                                  {score != null ? <span className="text-indigo-500"> · 分 {score.toFixed(4)}</span> : null}
                                </span>
                                <span className="line-clamp-2 block text-slate-500">
                                  {content ? content.slice(0, 120) : ""}
                                </span>
                              </span>
                            </li>
                          );
                        })}
                    </ul>
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-3">
              <button
                onClick={() => setGraphAdjust(null)}
                className="rounded-lg px-3 py-1.5 text-xs text-slate-500 transition hover:bg-slate-100"
              >
                取消
              </button>
              <button
                onClick={applyGraphAdjust}
                disabled={graphAdjust.loading}
                className="rounded-lg bg-accent px-4 py-1.5 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-40"
              >
                应用选中 {graphAdjust.selected.size} 条
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 检索引用详情弹窗：查看原始分块详细信息 */}
      {sourceDetail != null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="flex h-[80vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-slate-800">
                  {sourceDetail.detail?.document_title ?? sourceDetail.source.document_title ?? `文档 ${sourceDetail.source.document_id}`}
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  分块 #{sourceDetail.source.chunk_id}
                  {sourceDetail.detail?.page_index != null
                    ? ` · 第 ${sourceDetail.detail.page_index + 1} 页`
                    : ""}
                  {sourceDetail.detail?.reranked ? " · rerank 精排分" : ""}
                  {sourceDetail.detail?.score != null && sourceDetail.detail.score > 0
                    ? ` · 分 ${sourceDetail.detail.score.toFixed(4)}`
                    : ""}
                </p>
              </div>
              <button
                onClick={() => setSourceDetail(null)}
                className="shrink-0 rounded-lg px-2 py-1 text-xs text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              >
                关闭
              </button>
            </div>
            {sourceDetail.loading ? (
              <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
                加载分块详情…
              </div>
            ) : sourceDetail.detail ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 border-b border-slate-100 px-5 py-3 text-[11px] text-slate-500">
                  <span>
                    所属章节：<span className="text-slate-700">{sourceDetail.detail.section || "—"}</span>
                  </span>
                  <span>
                    来源：<span className="text-slate-700">{sourceDetail.detail.source || "—"}</span>
                  </span>
                  <span>
                    序号：<span className="text-slate-700">{sourceDetail.detail.seq ?? "—"}</span>
                  </span>
                  <span>
                    Token 数：<span className="text-slate-700">{sourceDetail.detail.token_count ?? "—"}</span>
                  </span>
                  <span>
                    字符范围：<span className="text-slate-700">
                      {sourceDetail.detail.char_start != null && sourceDetail.detail.char_end != null
                        ? `${sourceDetail.detail.char_start}–${sourceDetail.detail.char_end}`
                        : "—"}
                    </span>
                  </span>
                  <span>
                    所属文档：<span className="text-slate-700">#{sourceDetail.detail.document_id}</span>
                  </span>
                </div>
                <pre className="whitespace-pre-wrap px-5 py-4 font-mono text-xs leading-relaxed text-slate-700">
                  {sourceDetail.detail.content || "（无完整分块内容）"}
                </pre>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
                {sourceDetail.source.snippet}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 提示词预览弹窗：展示生成时发送给 AI 的完整提示词（与真实生成一致） */}
      {promptPreview != null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="flex h-[80vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-slate-800">
                  提示词预览 · {promptPreview.section.title || "（未命名小节）"}
                </h2>
                <p className="mt-0.5 truncate text-xs text-slate-400">
                  {promptPreview.loading
                    ? "正在组装提示词…"
                    : promptPreview.data
                      ? `检索资料 ${promptPreview.data.sources_count} 条${promptPreview.data.with_sources ? "" : "（生成时将先检索再拼入）"} · 与真实生成完全一致`
                      : ""}
                </p>
              </div>
              <button
                onClick={() => setPromptPreview(null)}
                className="shrink-0 rounded-lg px-2 py-1 text-xs text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              >
                关闭
              </button>
            </div>
            {promptPreview.error ? (
              <div className="flex flex-1 items-center justify-center p-6 text-sm text-red-500">
                {promptPreview.error}
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto bg-slate-50 p-4">
                {!promptPreview.loading && promptPreview.data && (
                  <pre className="whitespace-pre-wrap break-words rounded-lg bg-white p-4 font-mono text-[11px] leading-relaxed text-slate-600 shadow-sm">
                    {promptPreview.data.prompt}
                  </pre>
                )}
              </div>
            )}
            {promptPreview.data && !promptPreview.error && (
              <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3">
                <span
                  className="min-w-0 flex-1 truncate text-[11px] text-slate-400"
                  title={promptPreview.data.system}
                >
                  SYSTEM：{promptPreview.data.system.slice(0, 60)}
                </span>
                <button
                  onClick={() => {
                    const txt = promptPreview.data?.prompt || "";
                    navigator.clipboard?.writeText(txt).catch(() => {});
                  }}
                  className="shrink-0 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:bg-accent-hover"
                >
                  复制提示词
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 稿件会话信息弹窗：标题 / 挂载库 / 系统提示词 / 删除 */}
      {detailDraft != null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-800">稿件会话信息</h2>
            <p className="mt-1 text-xs text-slate-400">系统提示词随该稿件保存，按节生成时作为 AI 写作指令</p>
            <div className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">标题</label>
                <input
                  value={detailTitle}
                  onChange={(e) => setDetailTitle(e.target.value)}
                  placeholder="稿件标题"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">挂载知识库</label>
                <select
                  value={detailLibId}
                  onChange={(e) => setDetailLibId(e.target.value === "" ? "" : Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-accent focus:outline-none"
                >
                  <option value="">不挂载库</option>
                  {libraries.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-400">生成小节时先从该库检索与该节标题/思路相关的资料</p>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">系统提示词（AI 写作指令）</label>
                <textarea
                  value={detailSystem}
                  onChange={(e) => setDetailSystem(e.target.value)}
                  rows={9}
                  spellCheck={false}
                  placeholder="正在加载系统提示词…"
                  className="w-full resize-y rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs leading-relaxed focus:border-accent focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-400">
                  此处显示实际生效的提示词（稿件自定义，未自定义时为默认提示词），可直接补充、修改、删除要求，保存后随该稿件生效
                </p>
              </div>
              <p className="text-xs text-slate-400">
                创建于 {new Date(detailDraft.created_at).toLocaleDateString()} · 更新于{" "}
                {new Date(detailDraft.updated_at).toLocaleDateString()}
              </p>
            </div>
            <div className="mt-5 flex items-center justify-between gap-2">
              <button
                onClick={() => {
                  if (delDraftConfirm) {
                    void deleteDetailDraft();
                  } else {
                    setDelDraftConfirm(true);
                  }
                }}
                disabled={savingDetail}
                className={`rounded-lg border px-3 py-2 text-sm transition disabled:opacity-50 ${
                  delDraftConfirm
                    ? "border-red-600 bg-red-600 text-white hover:bg-red-700"
                    : "border-red-200 text-red-600 hover:bg-red-50"
                }`}
              >
                {delDraftConfirm ? "再次点击确认删除" : "删除稿件"}
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setDetailDraft(null)}
                  disabled={savingDetail}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  onClick={saveDetail}
                  disabled={savingDetail || detailTitle.trim() === ""}
                  className="rounded-lg bg-accent px-4 py-2 text-sm text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {savingDetail ? "保存中…" : "保存"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* AI 生成框架弹窗：输入论文主题/主要内容 → 生成各级标题框架 + 各节写作思路 */}
      {outlineOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-800">AI 生成论文框架</h2>
            <p className="mt-1 text-xs text-slate-400">
              描述论文主题与主要研究内容，AI 将生成各级标题框架，并为每个小节设计写作思路，生成后将替换当前大纲
            </p>
            <textarea
              value={outlinePrompt}
              onChange={(e) => setOutlinePrompt(e.target.value)}
              rows={7}
              placeholder={`例如：研究基于大语言模型与检索增强生成（RAG）的知识库问答系统在学术写作中的应用，设计并实现一个端到端的论文写作辅助工具，从知识库检索、大纲生成到分节内容撰写，并对其检索质量与生成效果进行评测。`}
              spellCheck={false}
              className="mt-4 w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm leading-relaxed outline-none focus:border-accent"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setOutlineOpen(false)}
                disabled={outlineLoading}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
              >
                取消
              </button>
              <button
                onClick={genOutline}
                disabled={outlineLoading || !outlinePrompt.trim()}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-hover disabled:opacity-50"
              >
                {outlineLoading ? "生成中…" : "生成框架"}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
