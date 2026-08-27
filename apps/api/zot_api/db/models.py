"""完整数据模型（P0 建表，后续阶段按需开放 API）。

分层设计：
- 文献层：Library / Document / Annotation / Note
- 知识库层：Chunk / Tag / chunk_tags / KnowledgeBase
- 系统层：User / Setting / Job
"""
from __future__ import annotations

import datetime as dt

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from ..core.db import Base


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


# ============================ 文献层 ============================

class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    email: Mapped[str | None] = mapped_column(String(255), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Library(Base):
    """文献库 / 集合（Zotero Collection 概念，支持树形嵌套）。"""

    __tablename__ = "libraries"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255))
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("libraries.id", ondelete="SET NULL"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)

    documents: Mapped[list["Document"]] = relationship(
        back_populates="library", cascade="all, delete-orphan"
    )


class Direction(Base):
    """研究方向字典：每用户独立，一篇论文可挂多个方向，逐条独立检索。"""

    __tablename__ = "directions"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(128))

    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_user_direction_name"),)


class Dataset(Base):
    """数据集字典：每用户独立，一篇论文可关联多个数据集。"""

    __tablename__ = "datasets"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(255))

    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_user_dataset_name"),)


class Author(Base):
    """作者字典：每用户独立，一篇论文可有多个作者。"""

    __tablename__ = "authors"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(128))

    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_user_author_name"),)


class Document(Base):
    """文献条目 = 元信息 + 原始文件 + 解析产物。"""

    __tablename__ = "documents"

    id: Mapped[int] = mapped_column(primary_key=True)
    library_id: Mapped[int] = mapped_column(
        ForeignKey("libraries.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)

    # Zotero 风格元信息（单值）
    title: Mapped[str | None] = mapped_column(String(512))
    abstract: Mapped[str | None] = mapped_column(Text)
    journal: Mapped[str | None] = mapped_column(String(255))
    year: Mapped[int | None] = mapped_column(Integer)
    doi: Mapped[str | None] = mapped_column(String(128))
    isbn: Mapped[str | None] = mapped_column(String(64))
    url: Mapped[str | None] = mapped_column(String(512))
    cite_key: Mapped[str | None] = mapped_column(String(128))

    # 复数元信息独立成表（一篇论文可有多条，逐条独立检索；不混在单字符串中）
    directions: Mapped[list["Direction"]] = relationship(
        secondary="document_directions", lazy="selectin"
    )
    datasets: Mapped[list["Dataset"]] = relationship(
        secondary="document_datasets", lazy="selectin"
    )
    author_items: Mapped[list["Author"]] = relationship(
        secondary="document_authors", lazy="selectin"
    )
    tag_items: Mapped[list["Tag"]] = relationship(
        secondary="document_tags", lazy="selectin"
    )

    # 文件
    filename: Mapped[str] = mapped_column(String(512))
    storage_path: Mapped[str] = mapped_column(String(1024))
    mime: Mapped[str] = mapped_column(String(128), default="application/pdf")
    size: Mapped[int] = mapped_column(Integer, default=0)
    page_count: Mapped[int | None] = mapped_column(Integer)

    # 解析状态机：pending → uploading/parsing → done/failed
    parse_status: Mapped[str] = mapped_column(String(32), default="pending", index=True)
    parsed_md_path: Mapped[str | None] = mapped_column(String(1024))
    parse_error: Mapped[str | None] = mapped_column(Text)
    parse_progress: Mapped[float | None] = mapped_column(Float)     # 0-100

    # 知识库状态
    kb_status: Mapped[str] = mapped_column(String(32), default="none")  # none/ready
    chunk_count: Mapped[int] = mapped_column(Integer, default=0)

    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )

    library: Mapped[Library] = relationship(back_populates="documents")
    annotations: Mapped[list["Annotation"]] = relationship(
        back_populates="document", cascade="all, delete-orphan"
    )
    chunks: Mapped[list["Chunk"]] = relationship(
        back_populates="document", cascade="all, delete-orphan"
    )

    @property
    def direction(self) -> list[str]:
        """研究方向列表（API 兼容字段）。"""
        return [d.name for d in self.directions]

    @property
    def dataset(self) -> list[str]:
        """数据集列表（API 兼容字段）。"""
        return [d.name for d in self.datasets]

    @property
    def authors(self) -> list[dict]:
        """作者列表（API 兼容字段，保持 [{"name": str}] 形状）。"""
        return [{"name": a.name} for a in self.author_items]

    @property
    def tags(self) -> list[str]:
        """标签列表（API 兼容字段）。"""
        return [t.name for t in self.tag_items]


class document_directions(Base):
    """文献 ↔ 研究方向 关联。"""

    __tablename__ = "document_directions"

    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )
    direction_id: Mapped[int] = mapped_column(
        ForeignKey("directions.id", ondelete="CASCADE"), primary_key=True
    )


class document_datasets(Base):
    """文献 ↔ 数据集 关联。"""

    __tablename__ = "document_datasets"

    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )
    dataset_id: Mapped[int] = mapped_column(
        ForeignKey("datasets.id", ondelete="CASCADE"), primary_key=True
    )


class document_authors(Base):
    """文献 ↔ 作者 关联。"""

    __tablename__ = "document_authors"

    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )
    author_id: Mapped[int] = mapped_column(
        ForeignKey("authors.id", ondelete="CASCADE"), primary_key=True
    )


class document_tags(Base):
    """文献 ↔ 标签 关联（标签字典与分片共用 tags 表）。"""

    __tablename__ = "document_tags"

    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )
    tag_id: Mapped[int] = mapped_column(
        ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True
    )


class Annotation(Base):
    """PDF 页级标注：高亮/下划线/批注。

    rects 存页面坐标（渲染用），text 存命中文本（检索用），
    page_index 提供溯源跳转。视觉坐标与文本偏移双保留。
    """

    __tablename__ = "annotations"

    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))

    kind: Mapped[str] = mapped_column(String(16))  # highlight|underline|note
    page_index: Mapped[int] = mapped_column(Integer)
    rects: Mapped[list] = mapped_column(JSON, default=list)   # [{x,y,w,h}]
    text: Mapped[str] = mapped_column(Text, default="")
    note: Mapped[str | None] = mapped_column(Text)            # kind=note 的批注内容
    color: Mapped[str | None] = mapped_column(String(16))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)

    document: Mapped[Document] = relationship(back_populates="annotations")


class Note(Base):
    """笔记：可挂载到 文献 / 标注 / 分片。"""

    __tablename__ = "notes"

    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    target_type: Mapped[str] = mapped_column(String(16))  # document|annotation|chunk
    target_id: Mapped[int | None] = mapped_column(Integer)
    content: Mapped[str] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


# ============================ 知识库层 ============================

class Tag(Base):
    """标签字典：分片标签（树形结构）与文献级标签共用。"""

    __tablename__ = "tags"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    color: Mapped[str | None] = mapped_column(String(16))
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("tags.id", ondelete="SET NULL"))

    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_user_tag_name"),)


class Chunk(Base):
    """分片：手动圈选(source=manual) 或 自动预切分(source=auto)。

    只有 status=ready 的分片进入知识库（嵌入 + 检索）。
    """

    __tablename__ = "chunks"

    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    content: Mapped[str] = mapped_column(Text)
    token_count: Mapped[int] = mapped_column(Integer, default=0)
    seq: Mapped[int] = mapped_column(Integer, default=0)
    source: Mapped[str] = mapped_column(String(16), default="auto")   # manual|auto
    status: Mapped[str] = mapped_column(String(16), default="draft", index=True)  # draft|to_embed|stored|excluded
    page_index: Mapped[int | None] = mapped_column(Integer)
    char_start: Mapped[int | None] = mapped_column(Integer)            # 相对 parsed.md 偏移
    char_end: Mapped[int | None] = mapped_column(Integer)
    section: Mapped[str | None] = mapped_column(String(255))           # 所属（段落标题等，手动填写）
    remark: Mapped[str | None] = mapped_column(Text)                   # 备注（主要信息，手动描述）
    parent_id: Mapped[int | None] = mapped_column(Integer, index=True) # 母块 id（二次分块产生的子块指向其母块）
    vector_id: Mapped[str | None] = mapped_column(String(128))         # LanceDB id
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )

    document: Mapped[Document] = relationship(back_populates="chunks")
    tags: Mapped[list[Tag]] = relationship(
        secondary="chunk_tags", lazy="selectin"
    )


class chunk_tags(Base):
    __tablename__ = "chunk_tags"

    chunk_id: Mapped[int] = mapped_column(
        ForeignKey("chunks.id", ondelete="CASCADE"), primary_key=True
    )
    tag_id: Mapped[int] = mapped_column(
        ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True
    )


class KnowledgeBase(Base):
    """可选：多知识库隔离（组合 Chunk）。"""

    __tablename__ = "knowledge_bases"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(255))
    description: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class knowledge_base_chunks(Base):
    __tablename__ = "knowledge_base_chunks"

    kb_id: Mapped[int] = mapped_column(
        ForeignKey("knowledge_bases.id", ondelete="CASCADE"), primary_key=True
    )
    chunk_id: Mapped[int] = mapped_column(
        ForeignKey("chunks.id", ondelete="CASCADE"), primary_key=True
    )


class VectorEntry(Base):
    """向量库条目：待嵌入分块嵌入后的向量 + 原始块信息快照。

    以 library_id 隔离（每个文献库对应一个向量库），chunk_id 唯一
    （同一分块重复嵌入时覆盖更新，不产生重复条目）。
    """

    __tablename__ = "vector_entries"

    id: Mapped[int] = mapped_column(primary_key=True)
    library_id: Mapped[int] = mapped_column(
        ForeignKey("libraries.id", ondelete="CASCADE"), index=True
    )
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    chunk_id: Mapped[int] = mapped_column(ForeignKey("chunks.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)

    # ---- 原始块信息快照（可视化展示用） ----
    document_title: Mapped[str | None] = mapped_column(String(512))
    seq: Mapped[int] = mapped_column(Integer, default=0)
    source: Mapped[str] = mapped_column(String(16), default="auto")  # manual|auto
    page_index: Mapped[int | None] = mapped_column(Integer)
    char_start: Mapped[int | None] = mapped_column(Integer)
    char_end: Mapped[int | None] = mapped_column(Integer)
    section: Mapped[str | None] = mapped_column(String(255))
    remark: Mapped[str | None] = mapped_column(Text)
    token_count: Mapped[int] = mapped_column(Integer, default=0)
    content: Mapped[str] = mapped_column(Text)

    # ---- 向量信息 ----
    model: Mapped[str] = mapped_column(String(64), default="text-embedding-v3")
    dimensions: Mapped[int] = mapped_column(Integer, default=1024)
    vector: Mapped[list[float]] = mapped_column(JSON)  # list[float]

    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )

    __table_args__ = (UniqueConstraint("chunk_id", name="uq_vector_entry_chunk"),)


# ============================ 对话问答 ============================

class Conversation(Base):
    """AI 问答会话：左侧对话列表条目，可挂载指定知识库。"""

    __tablename__ = "conversations"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    library_id: Mapped[int | None] = mapped_column(
        ForeignKey("libraries.id", ondelete="SET NULL")
    )
    title: Mapped[str] = mapped_column(String(255), default="新对话")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )

    messages: Mapped[list["Message"]] = relationship(
        back_populates="conversation", cascade="all, delete-orphan", order_by="Message.id"
    )


class Message(Base):
    """单条问答消息：role = user | assistant，assistant 携带检索来源快照。"""

    __tablename__ = "messages"

    id: Mapped[int] = mapped_column(primary_key=True)
    conversation_id: Mapped[int] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    role: Mapped[str] = mapped_column(String(16), default="user")  # user | assistant
    content: Mapped[str] = mapped_column(Text)
    sources: Mapped[list[dict]] = mapped_column(JSON, default=list)  # 检索引用快照
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)

    conversation: Mapped[Conversation] = relationship(back_populates="messages")


# ============================ AI 写作 ============================

class Draft(Base):
    """AI 写作稿件：左侧人工撰写框架 + 右侧 AI 填充结果。"""

    __tablename__ = "drafts"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    library_id: Mapped[int | None] = mapped_column(
        ForeignKey("libraries.id", ondelete="SET NULL"), index=True
    )
    title: Mapped[str] = mapped_column(String(255), default="未命名稿件")  # 稿件名（会话列表/顶部展示，与正文标题无关）
    doc_title: Mapped[str] = mapped_column(String(512), default="")  # 文档正式标题（论文题目，纳入大纲/全文/AI 提示词）
    content: Mapped[str] = mapped_column(Text, default="")   # 旧版整篇内容（新 UI 不再使用，保留兼容）
    result: Mapped[str] = mapped_column(Text, default="")    # 旧版整篇结果（新 UI 不再使用，保留兼容）
    system_prompt: Mapped[str] = mapped_column(Text, default="")  # 稿件绑定的系统提示词（空=用默认）
    sections: Mapped[list] = mapped_column(JSON, default=list)  # 结构化大纲：[{id,level,title,notes,result}]
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


# ============================ 系统层 ============================

class Setting(Base):
    """运行期可保存配置（API key 加密存储），优先级高于 .env。"""

    __tablename__ = "settings"

    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(128), unique=True)
    value: Mapped[str] = mapped_column(Text, default="")  # 敏感值用 core.crypto 加密
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class Job(Base):
    """后台任务（断点续传）：QUEUED → RUNNING → SUCCEEDED/FAILED/PAUSED。

    checkpoint JSON 保存任务阶段现场（如 mineru batch_id），
    进程重启后从断点恢复。
    """

    __tablename__ = "jobs"

    id: Mapped[int] = mapped_column(primary_key=True)
    type: Mapped[str] = mapped_column(String(64), index=True)   # PROCESS_DOCUMENT
    payload: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(32), default="QUEUED", index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, default=5)
    checkpoint: Mapped[dict] = mapped_column(JSON, default=dict)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    started_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


# ============================ Agent 工作流层 ============================

class Flow(Base):
    """可视化 Agent 工作流定义。

    graph_json 为 JSON 字符串：{nodes: [...], edges: [...], ...}，
    节点与画布一一对应，由 agent.compiler 编译为 LangGraph StateGraph。
    """

    __tablename__ = "flows"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(255))
    description: Mapped[str | None] = mapped_column(Text)
    graph_json: Mapped[str] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )
