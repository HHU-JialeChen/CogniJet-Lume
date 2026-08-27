/** API 客户端：REST + JWT，token 存 localStorage。 */
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://localhost:8000";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("zot_token");
}

export function setToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem("zot_token", token);
  else localStorage.removeItem("zot_token");
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string>),
  };
  if (!(init.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (res.status === 401) {
    setToken(null);
    if (typeof window !== "undefined") window.location.href = "/login";
    throw new ApiError(401, "未登录");
  }
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const body = await res.json();
      // FastAPI 422 的 detail 是错误数组，格式化为可读文本
      if (Array.isArray(body.detail)) {
        msg = body.detail
          .map((d: { msg?: string; loc?: unknown[] } | string) =>
            typeof d === "string" ? d : (d.msg ?? JSON.stringify(d)),
          )
          .join("；");
      } else {
        msg = body.detail ?? body.message ?? msg;
      }
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

async function requestText(path: string): Promise<string> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${path}`, { headers });
  if (!res.ok) throw new ApiError(res.status, `请求失败 (${res.status})`);
  return res.text();
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  del: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  upload: <T>(path: string, form: FormData) =>
    request<T>(path, { method: "POST", body: form }),
  text: (path: string) => requestText(path),
};

/**
 * SSE 流式请求（泛型）：POST 后逐事件回调。
 * 事件以 `data: {json}\n\n` 分隔；HTTP/网络错误抛 ApiError（AbortError 除外）。
 */
export async function streamEvents<T extends { type: string }>(
  path: string,
  body: unknown,
  onEvent: (ev: T) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (res.status === 401) {
    setToken(null);
    if (typeof window !== "undefined") window.location.href = "/login";
    throw new ApiError(401, "未登录");
  }
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const body = await res.json();
      msg = body.detail ?? body.message ?? msg;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, msg);
  }
  if (!res.body) throw new ApiError(0, "响应无数据流");

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = raw.split("\n").find((l) => l.startsWith("data:"));
      if (line) {
        try {
          onEvent(JSON.parse(line.slice(5).trim()) as T);
        } catch {
          /* 忽略格式异常的事件 */
        }
      }
    }
  }
}

export const streamChat = (
  path: string,
  body: unknown,
  onEvent: (ev: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> => streamEvents<ChatStreamEvent>(path, body, onEvent, signal);

// ==================== 类型 ====================

export interface User {
  id: number;
  username: string;
  email?: string | null;
}

export interface Library {
  id: number;
  name: string;
  description?: string | null;
  parent_id?: number | null;
  document_count: number;
  created_at: string;
}

export interface Document {
  id: number;
  library_id: number;
  title?: string | null;
  authors: { name: string }[];
  abstract?: string | null;
  journal?: string | null;
  year?: number | null;
  doi?: string | null;
  url?: string | null;
  cite_key?: string | null;
  direction: string[];
  dataset: string[];
  tags: string[];
  filename: string;
  size: number;
  page_count?: number | null;
  parse_status: "pending" | "parsing" | "done" | "failed";
  parse_progress?: number | null;
  parse_error?: string | null;
  kb_status: "none" | "ready";
  chunk_count: number;
  chunk_draft_count: number;
  chunk_to_embed_count: number;
  chunk_stored_count: number;
  created_at: string;
}

export interface AIStatus {
  llm_enabled: boolean;
  llm_model?: string | null;
  embedding_enabled: boolean;
  embedding_model?: string | null;
  embedding_dimensions?: number | null;
  mineru_enabled: boolean;
  mineru_model_version?: string | null;
  rerank_enabled: boolean;
  rerank_model?: string | null;
}

/** /settings/status 响应（key_masks 为已配置 key 的掩码；key_sources 为生效来源 env/db） */
export interface SettingsStatus {
  llm: AIStatus;
  configured_keys: string[];
  key_masks: Record<string, string>;
  key_sources: Record<string, "env" | "db">;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type AnnotationKind = "highlight" | "underline" | "note";

export interface Annotation {
  id: number;
  document_id: number;
  kind: AnnotationKind;
  page_index: number;
  rects: Rect[];
  text: string;
  note?: string | null;
  color?: string | null;
  created_at: string;
}

export interface AnnotationCreate {
  kind: AnnotationKind;
  page_index: number;
  rects: Rect[];
  text: string;
  note?: string | null;
  color?: string | null;
}

export interface Note {
  id: number;
  document_id: number;
  target_type: "document" | "annotation" | "chunk";
  target_id?: number | null;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface NoteCreate {
  target_type: "document" | "annotation" | "chunk";
  target_id?: number | null;
  content: string;
}

export type ChunkStatus = "draft" | "to_embed" | "stored" | "excluded";

export interface Chunk {
  id: number;
  document_id: number;
  content: string;
  token_count: number;
  seq: number;
  source: "manual" | "auto" | "sub";
  status: ChunkStatus;
  page_index?: number | null;
  char_start?: number | null;
  char_end?: number | null;
  section?: string | null;
  remark?: string | null;
  parent_id?: number | null;
  created_at: string;
  updated_at: string;
}

export interface SubdivideRequest {
  chunk_size?: number;
  overlap?: number;
}

export interface SubdivideResult {
  parent: Chunk;
  children: Chunk[];
}

/** 分块批处理请求：提供 status 则批量更新状态，否则批量删除（级联删除子块） */
export interface ChunkBatchRequest {
  ids: number[];
  status?: ChunkStatus;
}

export interface ChunkBatchResult {
  ids: number[];
  deleted: number;
  updated: number;
}

/** AI 智能分块参数（前端「设置」表单透传；0 表示不限制） */
export interface AutoChunkOptions {
  /** 目标块大小（tokens；0=不限制，AI 按语义把握 / 规则按默认） */
  chunk_size?: number;
  /** 相邻块重叠（tokens；0=不限制；规则分块生效，AI 语义分块自动衔接） */
  overlap?: number;
  /** auto=优先 AI 失败回退规则；ai=强制 AI 语义分块；rule=按规则分块 */
  mode?: "auto" | "ai" | "rule";
  /** 自定义分块系统提示词（覆盖内置默认；空 / 缺省用内置默认） */
  system_prompt?: string;
}

/** 智能分块默认系统提示词（前端「设置」面板展示 / 定制基线） */
export interface DefaultPromptResult {
  system_prompt: string;
}

/** AI 智能分块结果：mode=ai 表示 AI 语义分块；mode=rule 表示回退按章节规则分块 */
export interface AutoChunkResult {
  mode: "ai" | "rule";
  chunks: Chunk[];
  cleaned_chars: number;
  skipped_lines: number;
  note?: string | null;
}

export interface ChunkCreate {
  content: string;
  source?: "manual" | "auto";
  status?: ChunkStatus;
  page_index?: number | null;
  section?: string;
  remark?: string;
}

export interface ChunkUpdate {
  content?: string;
  status?: ChunkStatus;
  seq?: number;
  page_index?: number | null;
  section?: string | null;
  remark?: string | null;
}

// ==================== Vector / Embedding ====================

export interface EmbedResult {
  total: number;
  embedded: number;
  skipped: number;
  failed: number;
  errors: string[];
  model: string;
  dimensions: number;
}

/** 向量库条目：原始块所有基本信息 + 向量信息 */
export interface VectorEntry {
  id: number;
  library_id: number;
  document_id: number;
  chunk_id: number;
  document_title?: string | null;
  seq: number;
  source: "manual" | "auto";
  page_index?: number | null;
  char_start?: number | null;
  char_end?: number | null;
  section?: string | null;
  remark?: string | null;
  token_count: number;
  content: string;
  model: string;
  dimensions: number;
  vector: number[];
  created_at: string;
  updated_at: string;
}

/** 向量库概览 */
export interface VectorStoreInfo {
  library_id: number;
  library_name: string;
  model: string;
  dimensions: number;
  total_entries: number;
  total_tokens: number;
  document_count: number;
  chunk_count: number;
  updated_at?: string | null;
  entries: VectorEntry[];
}

/** 带 JWT 的 PDF 二进制获取（react-pdf 用）。 */
export async function fetchPdfBlob(docId: number | string): Promise<ArrayBuffer> {
  const token = getToken();
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/api/v1/documents/${docId}/file`, { headers });
  if (!res.ok) throw new ApiError(res.status, `PDF 加载失败 (${res.status})`);
  return res.arrayBuffer();
}

/** 带 JWT 下载文档原文件（触发浏览器下载）。 */
export async function downloadDocument(
  docId: number | string,
  filename?: string | null,
): Promise<void> {
  const token = getToken();
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/api/v1/documents/${docId}/file`, { headers });
  if (!res.ok) throw new ApiError(res.status, `下载失败 (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || `document-${docId}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ==================== Explore（知识库检索/图谱） ====================

export interface FacetItem {
  name: string;
  count: number;
  color?: string | null;
}

export interface SourceFacetItem {
  value: "auto" | "manual";
  count: number;
}

export interface DocumentFacetItem {
  id: number;
  title: string;
  count: number;
}

export interface ExploreFacets {
  library_id: number;
  library_name: string;
  total_entries: number;
  document_count: number;
  tags: FacetItem[];
  sources: SourceFacetItem[];
  belongings: FacetItem[];
  documents: DocumentFacetItem[];
  models: string[];
}

export interface SearchFilter {
  sources: string[];
  tags: string[];
  belongings: string[];
  document_ids: number[];
}

export interface LibrarySearchRequest {
  query: string;
  top_k: number;
  filters: SearchFilter;
  rerank?: boolean;
}

/** 获取知识库的可过滤维度（标签/来源/所属/文档），用于检索过滤选择 */
export const getLibraryFacets = (libraryId: number): Promise<ExploreFacets> =>
  api.get(`/api/v1/libraries/${libraryId}/explore/facets`);

/** 检索命中：原始分块全部信息 + 相似度 */
export interface SearchHit {
  chunk_id: number;
  document_id: number;
  document_title?: string | null;
  seq: number;
  source: "manual" | "auto";
  page_index?: number | null;
  char_start?: number | null;
  char_end?: number | null;
  section?: string | null;
  remark?: string | null;
  token_count: number;
  content: string;
  tags: string[];
  score: number;
  vec_score?: number | null;
  rank: number;
  reranked: boolean;
}

export interface LibrarySearchResponse {
  query: string;
  model: string;
  dimensions: number;
  took_ms: number;
  total_scanned: number;
  rerank_note?: string | null;
  results: SearchHit[];
}

export interface GraphNode {
  id: string;
  type: "document" | "chunk" | "tag";
  label: string;
  meta?: Record<string, unknown>;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: "contains" | "tagged" | "adjacent" | "parent";
}

export interface TransferItem {
  document_id: number;
  title?: string | null;
  status: "copied" | "skipped" | "failed";
  reason?: string | null;
  target_document_id?: number | null;
}

export interface TransferResult {
  mode: string;
  source_library_id: number;
  target_library_id: number;
  copied: TransferItem[];
  skipped: TransferItem[];
  failed: TransferItem[];
}

export interface BatchDeleteItem {
  document_id: number;
  title?: string | null;
  error?: string | null;
}

export interface BatchDeleteResult {
  deleted: BatchDeleteItem[];
  failed: BatchDeleteItem[];
}

export interface LibraryGraph {
  library_id: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  counts: { documents: number; chunks: number; tags: number };
  truncated: boolean;
}

// ==================== Chat（AI 问答） ====================

export interface Conversation {
  id: number;
  title: string;
  library_id: number | null;
  library_name: string | null;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export interface ChatSource {
  /** 检索引用快照：回答基于这些分块生成，前端友好展示 */
  chunk_id: number;
  document_id: number;
  document_title?: string | null;
  page_index?: number | null;
  section?: string | null;
  score: number;
  snippet: string;
  /** 完整分块内容（详情展示用） */
  content?: string | null;
  /** 该分数是否为 rerank 精排分（false/缺失 = 向量相似度） */
  reranked?: boolean;
}

export interface ChatMessage {
  id: number;
  conversation_id: number;
  role: "user" | "assistant";
  content: string;
  sources: ChatSource[];
  created_at: string;
}

export interface ChatReply {
  user_message: ChatMessage;
  assistant_message: ChatMessage;
}

/** SSE 流式问答事件（与后端 /messages/stream 一一对应） */
export type ChatStreamEvent =
  | { type: "user_message"; message: ChatMessage }
  | { type: "sources"; sources: ChatSource[] }
  | { type: "delta"; text: string }
  | { type: "done"; assistant_message: ChatMessage }
  | { type: "error"; message: string };

// ==================== AI 写作 ====================

export interface SectionRelation {
  target_id: string; // 被关联的其它小节 id
  note: string; // 与当前小节的关系描述
}

export interface DraftSection {
  id: string;
  level: number; // 1/2/3
  title: string;
  notes: string; // 左侧：写作思路与内容要点
  result: string; // 右侧：AI 生成的该节正文
  library_id?: number | null; // 该节独立挂载库；缺省/null=跟随稿件设置，-1=显式不挂库
  constraint?: string; // 该节检索约束（可选），使检索结果更贴合本节
  belongings?: string[]; // 该节检索过滤的块 section（所属）；空=全选（不限制）
  sources?: ChatSource[]; // 该节当前保存的检索引用（独立检索/图谱调整后，生成时直接采用）
  relations?: SectionRelation[]; // 上下文关联：引用其它小节并描述关系，生成时按需注入其写作要点
}

export interface Draft {
  id: number;
  title: string; // 稿件名（会话列表/顶部展示，与正文标题无关）
  doc_title: string; // 文档正式标题（论文题目，纳入大纲/全文/AI 提示词）
  library_id: number | null;
  library_name: string | null;
  content: string;
  result: string;
  system_prompt: string;
  sections: DraftSection[];
  created_at: string;
  updated_at: string;
}

export interface DraftUpdate {
  title?: string; // 稿件名
  doc_title?: string; // 文档正式标题（论文题目）
  library_id?: number | null;
  content?: string;
  result?: string;
  system_prompt?: string;
}

/** SSE 流式填充事件（与后端 /write/drafts/{id}/generate 一一对应） */
export type DraftStreamEvent =
  | { type: "sources"; sources: ChatSource[] }
  | { type: "delta"; text: string }
  | { type: "done"; draft: Draft }
  | { type: "error"; message: string };

/** 默认系统提示词（稿件未自定义时实际生效的写作指令），用于会话信息中展示起点 */
export const getWriteSystemPrompt = (): Promise<{ system_prompt: string }> =>
  api.get("/api/v1/write/system-prompt");

export const listDrafts = () => api.get<Draft[]>("/api/v1/write/drafts");

export const createDraft = (body?: { title?: string; library_id?: number | null }) =>
  api.post<Draft>("/api/v1/write/drafts", body ?? {});

export const updateDraft = (id: number, body: DraftUpdate) =>
  api.patch<Draft>(`/api/v1/write/drafts/${id}`, body);

export const deleteDraft = (id: number) => api.del<null>(`/api/v1/write/drafts/${id}`);

export const generateDraft = (
  id: number,
  body: { system?: string; library_id?: number | null },
  onEvent: (ev: DraftStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> =>
  streamEvents<DraftStreamEvent>(`/api/v1/write/drafts/${id}/generate`, body, onEvent, signal);

export const saveDraftSections = (id: number, sections: DraftSection[]): Promise<Draft> =>
  api.put<Draft>(`/api/v1/write/drafts/${id}/sections`, { sections });

/** AI 生成稿件框架：根据主题/内容描述生成各级标题 + 各节写作思路，替换稿件现有大纲 */
export const generateDraftOutline = (
  id: number,
  body: { prompt: string },
): Promise<{ title?: string | null; sections: DraftSection[] }> =>
  api.post(`/api/v1/write/drafts/${id}/outline`, body);

export type DraftSectionStreamEvent =
  | { type: "sources"; sources: ChatSource[] }
  | { type: "delta"; text: string }
  | { type: "done"; sections: DraftSection[] }
  | { type: "error"; message: string };

export const generateDraftSection = (
  id: number,
  sectionId: string,
  body: { system?: string; library_id?: number | null },
  onEvent: (ev: DraftSectionStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> =>
  streamEvents<DraftSectionStreamEvent>(
    `/api/v1/write/drafts/${id}/sections/${sectionId}/generate`,
    body,
    onEvent,
    signal,
  );

/** 独立检索该小节：只检索并把结果列表保存到该节，返回 sources（前端可再手动增减） */
export const searchDraftSection = (
  id: number,
  sectionId: string,
  body: { system?: string; library_id?: number | null },
): Promise<{ sources: ChatSource[] }> =>
  api.post(`/api/v1/write/drafts/${id}/sections/${sectionId}/search`, body);

/** 按节生成提示词预览（不调用 LLM）：返回真实生成时发送给模型的完整 user/system 提示词 */
export interface PromptPreviewResult {
  prompt: string;
  system: string;
  sources_count: number;
  with_sources: boolean;
  note?: string;
}

export const previewDraftSectionPrompt = (
  id: number,
  sectionId: string,
  body: { system?: string; library_id?: number | null },
): Promise<PromptPreviewResult> =>
  api.post(`/api/v1/write/drafts/${id}/sections/${sectionId}/prompt-preview`, body);

/** 知识库图谱（chunk 节点 meta 含完整分块信息），支持按 chunk_ids 限定子图 */
export const getLibraryGraph = (
  libraryId: number,
  limit = 500,
  chunkIds?: number[],
): Promise<LibraryGraph> => {
  const params = new URLSearchParams({ limit: String(limit) });
  if (chunkIds && chunkIds.length > 0) params.set("chunk_ids", chunkIds.join(","));
  return api.get(`/api/v1/libraries/${libraryId}/graph?${params.toString()}`);
};

// ==================== Agent 工作流（flows） ====================

export type FlowNodeType = "input" | "output" | "llm" | "condition";

export interface FlowNodeDef {
  id: string;
  type: FlowNodeType;
  label: string;
  position: { x: number; y: number };
  config: Record<string, unknown>;
}

export interface FlowEdgeDef {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
}

export interface FlowDefinitionBody {
  name: string;
  description: string;
  nodes: FlowNodeDef[];
  edges: FlowEdgeDef[];
}

export interface FlowOut {
  id: number;
  name: string;
  description?: string | null;
  graph: { nodes: FlowNodeDef[]; edges: FlowEdgeDef[] };
  created_at: string;
  updated_at: string;
}

export interface FlowValidateResult {
  valid: boolean;
  errors: string[];
}

/** SSE 工作流运行事件（与后端 /flows/{id}/run 一一对应） */
export type FlowRunEvent =
  | { type: "started"; thread_id: string }
  | { type: "node_start"; node: string }
  | { type: "node_done"; node: string; output: Record<string, unknown> }
  | { type: "delta"; text: string; node?: string | null }
  | {
      type: "done";
      output: Record<string, unknown>;
      tokens: number;
      state: Record<string, unknown>;
    }
  | { type: "error"; message: string };

export const listFlows = () => api.get<FlowOut[]>("/api/v1/flows");
export const getFlow = (id: number) => api.get<FlowOut>(`/api/v1/flows/${id}`);
export const createFlow = (body: FlowDefinitionBody) =>
  api.post<FlowOut>("/api/v1/flows", body);
export const updateFlow = (id: number, body: FlowDefinitionBody) =>
  api.put<FlowOut>(`/api/v1/flows/${id}`, body);
export const deleteFlow = (id: number) => api.del<null>(`/api/v1/flows/${id}`);
export const validateFlow = (id: number): Promise<FlowValidateResult> =>
  api.post(`/api/v1/flows/${id}/validate`);
export const runFlow = (
  id: number,
  body: { inputs: Record<string, unknown> },
  onEvent: (ev: FlowRunEvent) => void,
  signal?: AbortSignal,
): Promise<void> =>
  streamEvents<FlowRunEvent>(`/api/v1/flows/${id}/run`, body, onEvent, signal);
