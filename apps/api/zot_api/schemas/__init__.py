"""Pydantic DTO：请求/响应模型。"""
from __future__ import annotations

import datetime as dt

from pydantic import BaseModel, ConfigDict, Field


# ==================== Auth ====================

class LoginRequest(BaseModel):
    username: str
    password: str


class RegisterRequest(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=128)
    email: str | None = None


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    username: str
    email: str | None = None


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


# ==================== Library ====================

class LibraryCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    parent_id: int | None = None
    description: str | None = None


class LibraryUpdate(BaseModel):
    name: str | None = None
    parent_id: int | None = None
    description: str | None = None


class LibraryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    description: str | None = None
    parent_id: int | None
    created_at: dt.datetime
    document_count: int = 0


# ==================== Document ====================

class AuthorItem(BaseModel):
    name: str


class DocumentUpdate(BaseModel):
    title: str | None = None
    authors: list[AuthorItem] | None = None
    abstract: str | None = None
    journal: str | None = None
    year: int | None = None
    doi: str | None = None
    isbn: str | None = None
    url: str | None = None
    cite_key: str | None = None
    direction: list[str] | None = None
    dataset: list[str] | None = None
    tags: list[str] | None = None


class DocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    library_id: int
    title: str | None
    authors: list[dict]
    abstract: str | None
    journal: str | None
    year: int | None
    doi: str | None
    isbn: str | None
    url: str | None
    cite_key: str | None
    direction: list[str] = []
    dataset: list[str] = []
    tags: list[str] = []
    filename: str
    size: int
    page_count: int | None
    parse_status: str
    parse_progress: float | None
    parse_error: str | None
    kb_status: str
    chunk_count: int
    chunk_draft_count: int = 0      # 草稿分块数
    chunk_to_embed_count: int = 0   # 待嵌入分块数
    chunk_stored_count: int = 0     # 已入库分块数
    created_at: dt.datetime


class DocumentListOut(BaseModel):
    items: list[DocumentOut]
    total: int


# ==================== Settings ====================

class SettingUpdate(BaseModel):
    key: str
    value: str | None = None     # None 表示删除


class AIStatusOut(BaseModel):
    llm_enabled: bool
    llm_model: str | None
    embedding_enabled: bool
    embedding_model: str | None
    embedding_dimensions: int | None
    mineru_enabled: bool
    mineru_model_version: str | None
    rerank_enabled: bool
    rerank_model: str | None


class SettingOut(BaseModel):
    llm: AIStatusOut
    # 已配置 key 清单（数据库 + .env 合并，不返回明文）
    configured_keys: list[str]
    # 已配置 key 的掩码（如 ****abcd），供前端展示"值已配置"
    key_masks: dict[str, str] = Field(default_factory=dict)
    # 各 key 生效来源："db"（运行期保存）/ "env"（.env 或环境变量）
    key_sources: dict[str, str] = Field(default_factory=dict)


# ==================== Annotation / Note ====================

class RectItem(BaseModel):
    """页面比例坐标（0-1），与渲染 scale 无关。"""
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)


class AnnotationCreate(BaseModel):
    kind: str = Field(pattern="^(highlight|underline|note)$")
    page_index: int = Field(ge=0)
    rects: list[RectItem] = []
    text: str = ""
    note: str | None = None
    color: str | None = None


class AnnotationUpdate(BaseModel):
    kind: str | None = Field(default=None, pattern="^(highlight|underline|note)$")
    page_index: int | None = None
    rects: list[RectItem] | None = None
    text: str | None = None
    note: str | None = None          # 显式传 null 清除批注内容
    color: str | None = None


class AnnotationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    document_id: int
    kind: str
    page_index: int
    rects: list[dict]
    text: str
    note: str | None
    color: str | None
    created_at: dt.datetime


class NoteCreate(BaseModel):
    target_type: str = Field(default="document", pattern="^(document|annotation|chunk)$")
    target_id: int | None = None
    content: str = Field(min_length=1)


class NoteUpdate(BaseModel):
    target_type: str | None = Field(default=None, pattern="^(document|annotation|chunk)$")
    target_id: int | None = None
    content: str | None = None


class NoteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    document_id: int
    target_type: str
    target_id: int | None
    content: str
    created_at: dt.datetime
    updated_at: dt.datetime


# ==================== Chunk ====================

class ChunkCreate(BaseModel):
    content: str = Field(min_length=1, max_length=200_000)
    source: str = Field(default="manual", pattern="^(manual|auto)$")
    status: str = Field(
        default="draft", pattern="^(draft|to_embed|stored|excluded)$"
    )  # 草稿|待嵌入|已入库|已排除
    page_index: int | None = Field(default=None, ge=0)
    section: str | None = Field(default=None, max_length=255, description="所属（段落标题等）")
    remark: str | None = Field(default=None, max_length=5000, description="备注（主要信息）")


class ChunkUpdate(BaseModel):
    content: str | None = Field(default=None, min_length=1, max_length=200_000)
    status: str | None = Field(default=None, pattern="^(draft|to_embed|stored|excluded)$")
    seq: int | None = Field(default=None, ge=1)
    page_index: int | None = Field(default=None, ge=0)
    section: str | None = Field(default=None, max_length=255, description="所属（传 null 清空）")
    remark: str | None = Field(default=None, max_length=5000, description="备注（传 null 清空）")


class ChunkOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    document_id: int
    content: str
    token_count: int
    seq: int
    source: str
    status: str
    page_index: int | None
    char_start: int | None
    char_end: int | None
    section: str | None
    remark: str | None
    parent_id: int | None                 # 母块 id（二次分块产生的子块指向其母块）
    created_at: dt.datetime


class ChunkOptions(BaseModel):
    """AI 智能分块参数（前端「设置」表单透传）。"""

    chunk_size: int = Field(
        default=0, ge=0, le=4096,
        description="目标块大小（tokens；0=不限制，AI 按语义把握 / 规则按默认）",
    )
    overlap: int = Field(
        default=0, ge=0, le=512,
        description="相邻块重叠（tokens；0=不限制；规则分块生效，AI 语义分块自动衔接）",
    )
    mode: str = Field(
        default="auto", pattern="^(auto|ai|rule)$",
        description="auto=优先 AI 失败回退规则；ai=强制 AI 语义分块；rule=按规则分块",
    )
    system_prompt: str | None = Field(
        default=None, max_length=8000,
        description="自定义分块系统提示词（覆盖内置默认，可定制分块逻辑；空 / 缺省用内置默认）",
    )


class ChunkBatchRequest(BaseModel):
    """分块批处理请求：提供 status 则批量更新状态，否则批量删除。"""

    ids: list[int] = Field(..., min_length=1, max_length=500)
    status: str | None = Field(
        default=None, pattern="^(draft|to_embed|stored|excluded)$",
        description="目标状态（草稿/待嵌入/已入库/已排除）；不提供则批量删除",
    )


class ChunkBatchResult(BaseModel):
    """分块批处理结果。"""

    ids: list[int] = Field(default_factory=list)   # 实际受影响的分块 id（删除含级联子块）
    deleted: int = 0
    updated: int = 0


class AutoChunkResult(BaseModel):
    """AI 智能分块结果：mode=ai 表示 AI 语义分块；mode=rule 表示回退按章节规则分块。"""

    mode: str = Field(pattern="^(ai|rule)$")
    chunks: list[ChunkOut] = Field(default_factory=list)   # 文档全部分块（含手动）
    cleaned_chars: int = 0       # 规则清洗后有效文本字符数
    skipped_lines: int = 0       # 规则清洗 + AI 识别跳过的噪音行数
    note: str | None = None      # 说明（如回退原因）


class DefaultPromptResult(BaseModel):
    """智能分块当前生效的默认系统提示词（供前端设置面板展示 / 作为定制基线）。"""

    system_prompt: str


class SubdivideRequest(BaseModel):
    chunk_size: int = Field(default=512, ge=512, le=800, description="目标块大小（tokens）")
    overlap: int = Field(default=50, ge=32, le=120, description="相邻块重叠（tokens，约 6-15%）")


class SubdivideResult(BaseModel):
    parent: ChunkOut
    children: list[ChunkOut] = Field(default_factory=list)   # 空的表示父块未超过阈值无需拆分


# ==================== Vector / Embedding ====================

class EmbedRequest(BaseModel):
    """对勾选的论文（文档）执行嵌入。"""
    document_ids: list[int] = Field(
        default_factory=list, description="勾选的论文 id 列表（空列表 = 当前库全部）"
    )


class EmbedResult(BaseModel):
    total: int          # 本次处理的待嵌入分块总数
    embedded: int       # 新嵌入成功的数量
    skipped: int        # 已存在向量、跳过的数量
    failed: int         # 嵌入失败的数量
    errors: list[str] = Field(default_factory=list)  # 失败详情（块 id + 原因）
    model: str
    dimensions: int


class VectorEntryOut(BaseModel):
    """向量库条目：原始块所有基本信息 + 向量信息。"""
    model_config = ConfigDict(from_attributes=True)
    id: int
    library_id: int
    document_id: int
    chunk_id: int
    document_title: str | None
    seq: int
    source: str
    page_index: int | None
    char_start: int | None
    char_end: int | None
    section: str | None
    remark: str | None
    token_count: int
    content: str
    model: str
    dimensions: int
    vector: list[float]
    created_at: dt.datetime
    updated_at: dt.datetime


class VectorStoreInfo(BaseModel):
    """当前文献库对应的向量库概览。"""
    library_id: int
    library_name: str
    model: str
    dimensions: int
    total_entries: int       # 条目总数
    total_tokens: int        # 向量内容 token 总量
    document_count: int      # 覆盖文档数
    chunk_count: int         # 覆盖分块数
    updated_at: dt.datetime | None  # 最近一次写入时间
    entries: list[VectorEntryOut]


# ==================== Explore（知识库检索/图谱） ====================

class FacetItem(BaseModel):
    """单个维度选项（标签/章节等）。"""
    name: str
    count: int
    color: str | None = None


class SourceFacetItem(BaseModel):
    value: str
    count: int


class DocumentFacetItem(BaseModel):
    id: int
    title: str
    count: int


class ExploreFacets(BaseModel):
    """当前知识库可用于检索过滤的全部维度。"""
    library_id: int
    library_name: str
    total_entries: int       # 向量库条目总数
    document_count: int      # 覆盖文档数
    tags: list[FacetItem] = Field(default_factory=list)            # 分块标签
    sources: list[SourceFacetItem] = Field(default_factory=list)   # 分块来源 auto/manual
    belongings: list[FacetItem] = Field(default_factory=list)      # 分块「所属」文本框内容（remark）
    documents: list[DocumentFacetItem] = Field(default_factory=list)
    models: list[str] = Field(default_factory=list)


class SearchFilter(BaseModel):
    """多维过滤条件（均为可选，空列表表示不过滤）。"""
    sources: list[str] = Field(default_factory=list)      # ["auto"] / ["manual"]
    tags: list[str] = Field(default_factory=list)         # 分块标签名
    belongings: list[str] = Field(default_factory=list)   # 分块「所属」文本框内容（remark）
    document_ids: list[int] = Field(default_factory=list)


class LibrarySearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(default=10, ge=1, le=50)
    filters: SearchFilter = Field(default_factory=SearchFilter)
    # 是否启用二阶段精排（rerank）。未配置 Rerank Key 时自动降级为纯向量检索
    rerank: bool = False


class SearchHitOut(BaseModel):
    """单个检索命中：原始分块全部信息 + 相似度。"""
    chunk_id: int
    document_id: int
    document_title: str | None
    seq: int
    source: str
    page_index: int | None
    char_start: int | None
    char_end: int | None
    section: str | None
    remark: str | None
    token_count: int
    content: str
    tags: list[str] = Field(default_factory=list)
    score: float        # 最终排序分：未 rerank 时为余弦相似度 [-1, 1]；rerank 后为相关性分数 [0, 1]
    vec_score: float | None = None   # 原始向量余弦相似度（rerank 时保留供对比）
    rank: int
    reranked: bool = False   # 该结果是否经过 rerank 精排


class LibrarySearchResponse(BaseModel):
    query: str
    model: str
    dimensions: int
    took_ms: int
    total_scanned: int      # 参与相似度计算的总条目数
    results: list[SearchHitOut]
    rerank_note: str | None = None   # 请求了 rerank 但未能精排时的原因（未配置/调用失败），成功时为 None


class GraphNodeOut(BaseModel):
    id: str                          # "doc-1" / "chunk-12" / "tag-3"
    type: str                        # document | chunk | tag
    label: str
    meta: dict = Field(default_factory=dict)


class GraphEdgeOut(BaseModel):
    source: str
    target: str
    kind: str                        # contains（文档→分块）| tagged（分块/文档→标签）| parent（子块→母块）


class LibraryGraphOut(BaseModel):
    library_id: int
    nodes: list[GraphNodeOut] = Field(default_factory=list)
    edges: list[GraphEdgeOut] = Field(default_factory=list)
    counts: dict = Field(default_factory=dict)   # {documents, chunks, tags}
    truncated: bool = False          # 是否因规模限制截断（未展示全部分块）


# ==================== Job ====================

class JobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    type: str
    status: str
    attempts: int
    error: str | None
    created_at: dt.datetime


# ==================== Chat（AI 问答） ====================

class ConversationCreate(BaseModel):
    library_id: int | None = None
    title: str | None = Field(default=None, max_length=255)


class ConversationUpdate(BaseModel):
    library_id: int | None = None
    title: str | None = Field(default=None, max_length=255)


class ConversationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    title: str
    library_id: int | None
    library_name: str | None = None
    message_count: int = 0
    created_at: dt.datetime
    updated_at: dt.datetime


class ChatMessageRequest(BaseModel):
    content: str = Field(min_length=1, max_length=4000)


class ChatSourceOut(BaseModel):
    """检索引用快照：回答基于这些分块生成，前端友好展示。"""

    chunk_id: int
    document_id: int
    document_title: str | None = None
    page_index: int | None = None
    section: str | None = None
    score: float = 0.0
    snippet: str = ""
    # 完整分块内容（详情展示用，可空）；reranked：score 是否为精排分
    content: str | None = None
    reranked: bool = False


class ChatMessageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    conversation_id: int
    role: str
    content: str
    sources: list[dict] = Field(default_factory=list)
    created_at: dt.datetime


class ChatReplyOut(BaseModel):
    user_message: ChatMessageOut
    assistant_message: ChatMessageOut


# ==================== Write（AI 写作） ====================

class DraftCreate(BaseModel):
    title: str | None = Field(default=None, max_length=255)  # 稿件名
    doc_title: str | None = Field(default=None, max_length=512)  # 文档正式标题（论文题目）
    library_id: int | None = None
    system_prompt: str | None = Field(default=None, max_length=4000)


class DraftUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=255)  # 稿件名
    doc_title: str | None = Field(default=None, max_length=512)  # 文档正式标题（论文题目）
    library_id: int | None = None
    content: str | None = None
    result: str | None = None
    system_prompt: str | None = Field(default=None, max_length=4000)


class DraftOutlineRequest(BaseModel):
    """AI 生成稿件框架：用户输入论文主题 / 主要内容描述，返回大纲。"""

    prompt: str = Field(..., max_length=4000)


class SectionSourceOut(BaseModel):
    """小节保存的检索引用快照：随小节持久化，独立检索/图谱调整后作为该节生成依据。"""

    chunk_id: int
    document_id: int
    document_title: str | None = None
    page_index: int | None = None
    section: str | None = None
    score: float = 0.0
    snippet: str = ""
    # 完整分块内容（详情展示用）；reranked：score 是否为精排分
    content: str | None = None
    reranked: bool = False


class SectionRelationItem(BaseModel):
    """上下文关联：引用其它小节 id，并描述与当前小节的关系。

    生成当前小节时，被关联章节的写作要点会与其关系描述一起注入提示词，
    提供精准上下文，避免全量输出所有小节 notes 浪费上下文。
    """

    target_id: str
    note: str = ""


class DraftSectionItem(BaseModel):
    """结构化大纲节点：level=1/2/3，notes=左侧写作思路，result=右侧生成正文。

    library_id: 该节独立挂载库（None=跟随稿件设置，-1=显式不挂库）
    constraint:  该节检索约束（可选），用于让检索结果更贴合本节
    belongings:  该节检索过滤的块 section（所属，空列表=全选不过滤）
    sources:     该节当前保存的检索引用（可手动增减，生成时直接采用）
    relations:   该节的上下文关联（其它小节 id + 关系描述），生成时按需注入其写作要点
    """

    id: str
    level: int = Field(ge=1, le=3)
    title: str = ""
    notes: str = ""
    result: str = ""
    library_id: int | None = None
    constraint: str = ""
    belongings: list[str] = Field(default_factory=list)
    sources: list[SectionSourceOut] = Field(default_factory=list)
    relations: list[SectionRelationItem] = Field(default_factory=list)


class DraftOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    title: str
    doc_title: str = ""
    library_id: int | None
    library_name: str | None = None
    content: str
    result: str
    system_prompt: str
    sections: list[DraftSectionItem] = []
    created_at: dt.datetime
    updated_at: dt.datetime


class DraftGenerateRequest(BaseModel):
    """生成填充请求：system 为本次覆盖的系统提示词（可空，空时用稿件绑定的 system_prompt，再空用默认）。"""

    system: str | None = Field(default=None, max_length=4000)
    library_id: int | None = None


class DraftSectionsUpdate(BaseModel):
    """按节保存请求：整体覆盖稿件的大纲树。"""

    sections: list[DraftSectionItem] = Field(default_factory=list, max_length=200)


class DraftSectionGenerateRequest(BaseModel):
    """按节生成请求：仅生成指定小节正文。"""

    system: str | None = Field(default=None, max_length=4000)
    library_id: int | None = None
