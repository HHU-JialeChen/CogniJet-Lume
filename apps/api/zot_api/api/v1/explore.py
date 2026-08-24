"""知识库探索路由：多维度检索 / 维度聚合 / 图谱数据。

- GET   /libraries/{id}/explore/facets   维度聚合（标签/来源/章节/文档 过滤选项）
- POST  /libraries/{id}/search           语义检索（查询嵌入 + 余弦相似度 + 多维过滤）
- GET   /libraries/{id}/graph            图谱数据（文档-分块-标签 关系图）
"""
from __future__ import annotations

import time

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ...core.db import get_db
from ...core.embeddings import embed_texts, get_embedding_config
from ...core.rerank import get_rerank_config, rerank_documents
from ...db.models import (
    Chunk,
    Document,
    Library,
    Tag,
    User,
    VectorEntry,
    chunk_tags,
    document_tags,
)
from ...schemas import (
    DocumentFacetItem,
    ExploreFacets,
    FacetItem,
    GraphEdgeOut,
    GraphNodeOut,
    LibraryGraphOut,
    LibrarySearchRequest,
    LibrarySearchResponse,
    SearchHitOut,
    SourceFacetItem,
)
from ..deps import get_current_user

router = APIRouter(prefix="/libraries", tags=["explore"])

# 图谱规模上限
MAX_GRAPH_CHUNKS = 80
MAX_GRAPH_TAGS = 40
MAX_GRAPH_DOCS = 30

# 探索检索 rerank：送入精排的候选上限（向量召回后按余弦分取前 N）
RERANK_CANDIDATES_MAX = 30


async def _get_owned_library(library_id: int, user: User, db: AsyncSession) -> Library:
    lib = await db.get(Library, library_id)
    if lib is None or lib.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "知识库不存在")
    return lib


def _cosine(a: list[float], b: list[float]) -> float:
    """余弦相似度 [-1, 1]。"""
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = 0.0
    na = nb = 0.0
    for x, y in zip(a, b):
        dot += x * y
        na += x * x
        nb += y * y
    if na == 0 or nb == 0:
        return 0.0
    return dot / ((na**0.5) * (nb**0.5))


def _short(text: str, limit: int = 40) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit] + "…"


# ==================== facets ====================

@router.get("/{library_id}/explore/facets", response_model=ExploreFacets)
async def get_explore_facets(
    library_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """聚合当前知识库向量库的所有可过滤维度。"""
    lib = await _get_owned_library(library_id, user, db)

    total_entries = (
        await db.scalar(
            select(func.count(VectorEntry.id)).where(VectorEntry.library_id == lib.id)
        )
    ) or 0

    doc_ids = (
        await db.execute(
            select(VectorEntry.document_id)
            .where(VectorEntry.library_id == lib.id)
            .distinct()
        )
    ).scalars().all()
    document_count = len(doc_ids)

    # 分块标签（含颜色）
    tags: list[FacetItem] = []
    if total_entries:
        rows = (
            await db.execute(
                select(Tag.name, Tag.color, func.count(func.distinct(VectorEntry.chunk_id)))
                .select_from(chunk_tags)
                .join(Tag, Tag.id == chunk_tags.tag_id)
                .join(VectorEntry, VectorEntry.chunk_id == chunk_tags.chunk_id)
                .where(VectorEntry.library_id == lib.id)
                .group_by(Tag.id, Tag.name, Tag.color)
                .order_by(func.count(func.distinct(VectorEntry.chunk_id)).desc())
                .limit(50)
            )
        ).all()
        tags = [FacetItem(name=n, count=c, color=col) for n, col, c in rows]

    # 来源
    sources = [
        SourceFacetItem(value=r[0], count=r[1])
        for r in (
            await db.execute(
                select(VectorEntry.source, func.count(VectorEntry.id))
                .where(VectorEntry.library_id == lib.id)
                .group_by(VectorEntry.source)
            )
        ).all()
    ]

    # 所属（分块「所属」文本框内容 = chunks.section，附带聚合数量）
    belonging_rows = (
        await db.execute(
            select(Chunk.section, func.count(VectorEntry.id))
            .join(VectorEntry, VectorEntry.chunk_id == Chunk.id)
            .where(
                VectorEntry.library_id == lib.id,
                Chunk.section.is_not(None),
                func.trim(Chunk.section) != "",
            )
            .group_by(Chunk.section)
            .order_by(func.count(VectorEntry.id).desc(), Chunk.section)
            .limit(40)
        )
    ).all()
    belongings = [
        FacetItem(name=r.strip(), count=c) for r, c in belonging_rows if r and r.strip()
    ]

    # 覆盖文档（标题 + 条目数）
    documents: list[DocumentFacetItem] = []
    if doc_ids:
        docs = (
            await db.execute(select(Document).where(Document.id.in_(doc_ids)))
        ).scalars().all()
        count_rows = {
            r[0]: r[1]
            for r in (
                await db.execute(
                    select(VectorEntry.document_id, func.count(VectorEntry.id))
                    .where(
                        VectorEntry.library_id == lib.id,
                        VectorEntry.document_id.in_(doc_ids),
                    )
                    .group_by(VectorEntry.document_id)
                )
            ).all()
        }
        documents = [
            DocumentFacetItem(id=d.id, title=d.title or d.filename, count=count_rows.get(d.id, 0))
            for d in docs
        ]

    models = (
        await db.execute(
            select(VectorEntry.model)
            .where(VectorEntry.library_id == lib.id)
            .distinct()
        )
    ).scalars().all()

    return ExploreFacets(
        library_id=lib.id,
        library_name=lib.name,
        total_entries=total_entries,
        document_count=document_count,
        tags=tags,
        sources=sources,
        belongings=belongings,
        documents=documents,
        models=list(models),
    )


# ==================== search ====================

@router.post("/{library_id}/search", response_model=LibrarySearchResponse)
async def search_library(
    library_id: int,
    req: LibrarySearchRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """语义检索：查询文本嵌入 → 与库内全部向量算余弦相似度 → 多维过滤 → top_k。"""
    lib = await _get_owned_library(library_id, user, db)

    config = get_embedding_config()
    if config is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "未配置嵌入 API Key（EMBEDDING_API_KEY），请先在 AI 设置中配置",
        )

    t0 = time.perf_counter()
    query_vec = (await embed_texts([req.query.strip()], config, text_type="query"))[0]

    entries = (
        await db.execute(
            select(VectorEntry).where(VectorEntry.library_id == lib.id)
        )
    ).scalars().all()
    scanned = len(entries)
    if not scanned:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "当前知识库向量库为空，请先执行「嵌入所选」",
        )

    f = req.filters

    # 标签过滤集合（chunk_id → set）
    tag_filter_chunk_ids: set[int] | None = None
    if f.tags:
        tag_filter_chunk_ids = set(
            (
                await db.execute(
                    select(chunk_tags.chunk_id)
                    .join(Tag, Tag.id == chunk_tags.tag_id)
                    .where(Tag.name.in_(f.tags))
                )
            ).scalars().all()
        )

    # 分块标签映射（一次查询全部，避免 N+1）
    tag_map: dict[int, list[str]] = {}
    if entries:
        rows = (
            await db.execute(
                select(chunk_tags.chunk_id, Tag.name)
                .join(Tag, Tag.id == chunk_tags.tag_id)
                .where(chunk_tags.chunk_id.in_([e.chunk_id for e in entries]))
            )
        ).all()
        for cid, name in rows:
            tag_map.setdefault(cid, []).append(name)

    # 分块所属映射（以分块基本属性 section 为准，vector 表为嵌入时快照可能过期）
    section_map: dict[int, str | None] = {}
    if entries:
        rows = (
            await db.execute(
                select(Chunk.id, Chunk.section).where(
                    Chunk.id.in_([e.chunk_id for e in entries])
                )
            )
        ).all()
        section_map = dict(rows)

    hits: list[tuple[float, VectorEntry, list[str]]] = []
    for e in entries:
        if f.sources and e.source not in f.sources:
            continue
        if f.belongings and (section_map.get(e.chunk_id) or "").strip() not in f.belongings:
            continue
        if f.document_ids and e.document_id not in f.document_ids:
            continue
        if tag_filter_chunk_ids is not None and e.chunk_id not in tag_filter_chunk_ids:
            continue
        hits.append((_cosine(query_vec, e.vector or []), e, tag_map.get(e.chunk_id, [])))

    hits.sort(key=lambda x: x[0], reverse=True)

    # 可选二阶段精排：向量粗排 → rerank 精排（未配置 Key / 候选过少 / 调用失败时自动降级）
    reranked = False
    rerank_note: str | None = None
    vec_map: dict[int, float] | None = None  # chunk_id → 原始向量分，供精排后对比展示
    if req.rerank:
        if get_rerank_config() is None:
            rerank_note = "未配置 Rerank Key，已使用向量检索排序"
        elif len(hits) <= 1:
            rerank_note = "候选不足，已跳过精排"
        else:
            # 候选数至少覆盖 top_k，最多 RERANK_CANDIDATES_MAX 条
            n = min(max(req.top_k, RERANK_CANDIDATES_MAX), len(hits))
            candidates = hits[:n]
            scores = await rerank_documents(
                req.query,
                [e.content.strip()[:180].replace("\n", " ") for _, e, _ in candidates],
            )
            if scores is not None:
                vec_map = {e.chunk_id: vs for vs, e, _ in candidates}
                pairs = sorted(zip(candidates, scores), key=lambda p: p[1], reverse=True)
                hits = [(s, e, tags) for (_, e, tags), s in pairs]
                reranked = True
            else:
                rerank_note = "Rerank 调用失败，已降级为向量检索排序"

    results = [
        SearchHitOut(
            chunk_id=e.chunk_id,
            document_id=e.document_id,
            document_title=e.document_title,
            seq=e.seq,
            source=e.source,
            page_index=e.page_index,
            char_start=e.char_start,
            char_end=e.char_end,
            section=section_map.get(e.chunk_id) or e.section,
            remark=e.remark,
            token_count=e.token_count,
            content=e.content,
            tags=tags,
            score=round(score, 4),
            vec_score=(
                round(vec_map[e.chunk_id], 4)
                if vec_map is not None and e.chunk_id in vec_map
                else None
            ),
            rank=rank,
            reranked=reranked,
        )
        for rank, (score, e, tags) in enumerate(hits[: req.top_k], start=1)
    ]

    return LibrarySearchResponse(
        query=req.query,
        model=config.model,
        dimensions=config.dimensions,
        took_ms=int((time.perf_counter() - t0) * 1000),
        total_scanned=scanned,
        results=results,
        rerank_note=rerank_note,
    )


# ==================== graph ====================

@router.get("/{library_id}/graph", response_model=LibraryGraphOut)
async def get_library_graph(
    library_id: int,
    limit: int = Query(default=120, ge=1, le=500, description="分块节点数量上限"),
    chunk_ids: str | None = Query(
        default=None, description="逗号分隔的分块 id，限定子图（检索聚焦）"
    ),
    document_id: int | None = Query(
        default=None, description="仅构建该文档的子图：该文档全部非草稿分块（含待嵌入子块与已排除母块）"
    ),
    tag_id: int | None = Query(
        default=None, description="仅构建以该标签为中心的子图：该标签关联的分块/文档及其关联节点"
    ),
    section: str | None = Query(
        default=None, description="仅构建以该所属（section，如“论文引言”）为中心的子图：该所属的全部分块及其关联节点"
    ),
    include_adjacent: bool = Query(
        default=False, description="是否包含同一文档内相邻分块的前后文关系边（adjacent），默认关闭"
    ),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """知识图谱：文档 → 分块（contains）与 分块/文档 → 标签（tagged）关系图。

    以 chunks 表（权威数据源）构建，而非向量表：
    - 展示所有非草稿分块（stored / to_embed / excluded），保证未入库的细分后子块、
      已拆分的母块也能出现在图谱中，形成「论文 → 母块 → 子块」的发散关联；
    - 无 chunk_ids / document_id 时展示全库最近更新的分块（limit 截断）；
    - 有 chunk_ids 时仅构建子图（检索结果聚焦展示）。
    """
    lib = await _get_owned_library(library_id, user, db)

    stmt = (
        select(Chunk)
        .join(Document, Document.id == Chunk.document_id)
        .where(Document.library_id == lib.id, Chunk.status != "draft")
    )
    if chunk_ids:
        ids = [int(x) for x in chunk_ids.split(",") if x.strip().isdigit()]
        if ids:
            stmt = stmt.where(Chunk.id.in_(ids))
    if document_id is not None:
        stmt = stmt.where(Chunk.document_id == document_id)
    if section is not None:
        stmt = stmt.where(Chunk.section == section)
    if tag_id is not None:
        # 以标签为中心：该标签直接关联的分块 + 该标签关联文档的全部非草稿分块
        tagged_chunk_ids = set(
            (
                await db.execute(
                    select(chunk_tags.chunk_id).where(chunk_tags.tag_id == tag_id)
                )
            ).scalars().all()
        )
        tagged_doc_ids = set(
            (
                await db.execute(
                    select(document_tags.document_id).where(document_tags.tag_id == tag_id)
                )
            ).scalars().all()
        )
        if tagged_doc_ids:
            tagged_chunk_ids |= set(
                (
                    await db.execute(
                        select(Chunk.id).where(Chunk.document_id.in_(tagged_doc_ids))
                    )
                ).scalars().all()
            )
        stmt = (
            stmt.where(Chunk.id.in_(tagged_chunk_ids)) if tagged_chunk_ids else stmt.where(Chunk.id.in_([]))
        )
    chunk_rows = (
        await db.execute(stmt.order_by(Chunk.updated_at.desc()).limit(limit))
    ).scalars().all()

    if not chunk_rows:
        return LibraryGraphOut(
            library_id=lib.id,
            nodes=[],
            edges=[],
            counts={"documents": 0, "chunks": 0, "tags": 0},
            truncated=False,
        )

    # 母子关系：子块 → 母块；母块若因 limit 截断/过滤不在展示集，补查（母块非草稿，通常 excluded）
    chunk_by_id: dict[int, Chunk] = {c.id: c for c in chunk_rows}
    child_of: dict[int, int | None] = {c.id: c.parent_id for c in chunk_rows}
    missing_parents = {pid for pid in child_of.values() if pid is not None} - set(chunk_by_id)
    if missing_parents:
        extra = (
            await db.execute(
                select(Chunk).where(
                    Chunk.id.in_(missing_parents), Chunk.status != "draft"
                )
            )
        ).scalars().all()
        for pc in extra:
            chunk_by_id[pc.id] = pc

    doc_ids = sorted({c.document_id for c in chunk_by_id.values()})
    docs = (
        (await db.execute(select(Document).where(Document.id.in_(doc_ids)))).scalars().all()
        if doc_ids
        else []
    )
    doc_map = {d.id: d for d in docs}

    shown_ids = list(chunk_by_id.keys())

    # 分块标签
    chunk_tag_rows = (
        await db.execute(
            select(chunk_tags.chunk_id, Tag.id, Tag.name, Tag.color)
            .join(Tag, Tag.id == chunk_tags.tag_id)
            .where(chunk_tags.chunk_id.in_(shown_ids))
        )
    ).all()
    chunk_tags_map: dict[int, list[tuple[int, str, str | None]]] = {}
    for cid, tid, tname, tcolor in chunk_tag_rows:
        chunk_tags_map.setdefault(cid, []).append((tid, tname, tcolor))

    # 文档标签
    doc_tag_rows = (
        await db.execute(
            select(document_tags.document_id, Tag.id, Tag.name, Tag.color)
            .join(Tag, Tag.id == document_tags.tag_id)
            .where(document_tags.document_id.in_(doc_ids))
        )
    ).all() if doc_ids else []
    doc_tags_map: dict[int, list[tuple[int, str, str | None]]] = {}
    for did, tid, tname, tcolor in doc_tag_rows:
        doc_tags_map.setdefault(did, []).append((tid, tname, tcolor))

    # 母块标记：被其他展示块作为 parent 引用的块
    parent_ids_shown = {pid for pid in child_of.values() if pid is not None}

    nodes: list[GraphNodeOut] = []
    edges: list[GraphEdgeOut] = []
    tag_seen: dict[int, str] = {}  # tag_id -> node id
    truncated = False

    # 文档节点
    for d in docs:
        nodes.append(
            GraphNodeOut(
                id=f"doc-{d.id}",
                type="document",
                label=d.title or d.filename,
                meta={"document_id": d.id, "filename": d.filename},
            )
        )

    # 分块节点 + 文档→分块边 + 分块→标签边
    for c in chunk_by_id.values():
        cid = f"chunk-{c.id}"
        is_parent = c.id in parent_ids_shown
        nodes.append(
            GraphNodeOut(
                id=cid,
                type="chunk",
                label=_short(c.content, 32),
                meta={
                    "chunk_id": c.id,
                    "document_id": c.document_id,
                    "seq": c.seq,
                    "page_index": c.page_index,
                    "section": c.section,
                    "source": c.source,
                    "token_count": c.token_count,
                    "content": c.content,
                    "parent_id": c.parent_id,
                    "status": c.status,
                    "parent": is_parent,       # 母块（已拆分为子块，不直接入库检索）
                    "subdivided": is_parent,
                },
            )
        )
        edges.append(
            GraphEdgeOut(source=f"doc-{c.document_id}", target=cid, kind="contains")
        )
        for tid, tname, tcolor in chunk_tags_map.get(c.id, []):
            if tid not in tag_seen:
                if len(tag_seen) >= MAX_GRAPH_TAGS:
                    truncated = True
                    continue
                nid = f"tag-{tid}"
                tag_seen[tid] = nid
                nodes.append(
                    GraphNodeOut(
                        id=nid,
                        type="tag",
                        label=tname,
                        meta={"tag_id": tid, "color": tcolor},
                    )
                )
            edges.append(
                GraphEdgeOut(source=cid, target=tag_seen[tid], kind="tagged")
            )

    # 文档→标签边
    for d in docs:
        for tid, tname, tcolor in doc_tags_map.get(d.id, []):
            if tid not in tag_seen:
                if len(tag_seen) >= MAX_GRAPH_TAGS:
                    truncated = True
                    continue
                nid = f"tag-{tid}"
                tag_seen[tid] = nid
                nodes.append(
                    GraphNodeOut(
                        id=nid,
                        type="tag",
                        label=tname,
                        meta={"tag_id": tid, "color": tcolor},
                    )
                )
            edges.append(
                GraphEdgeOut(source=f"doc-{d.id}", target=tag_seen[tid], kind="tagged")
            )

    # 母子关系边（子块 → 母块）
    for child_id, pid in child_of.items():
        if pid is not None and pid in chunk_by_id:
            edges.append(
                GraphEdgeOut(
                    source=f"chunk-{child_id}",
                    target=f"chunk-{pid}",
                    kind="parent",
                )
            )

    # 同一文档内相邻分块关系边（体现块与块的前后文关系）
    if include_adjacent:
        by_doc: dict[int, list[Chunk]] = {}
        for c in chunk_by_id.values():
            by_doc.setdefault(c.document_id, []).append(c)
        for doc_chunks in by_doc.values():
            doc_chunks.sort(key=lambda x: x.seq if x.seq is not None else 0)
            for a, b in zip(doc_chunks, doc_chunks[1:]):
                edges.append(
                    GraphEdgeOut(
                        source=f"chunk-{a.id}",
                        target=f"chunk-{b.id}",
                        kind="adjacent",
                    )
                )

    if len(nodes) > MAX_GRAPH_DOCS + MAX_GRAPH_CHUNKS + MAX_GRAPH_TAGS:
        truncated = True

    return LibraryGraphOut(
        library_id=lib.id,
        nodes=nodes,
        edges=edges,
        counts={
            "documents": len(docs),
            "chunks": len(chunk_by_id),
            "tags": len(tag_seen),
        },
        truncated=truncated,
    )
