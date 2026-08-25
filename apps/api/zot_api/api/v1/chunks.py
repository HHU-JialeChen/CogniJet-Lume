"""分块路由：列表 / 自动分块（按章节）/ 手动创建 / 编辑 / 删除。

分块状态流转：draft(草稿) → to_embed(待嵌入) → stored(已入库)，
分别标记"可编辑"、"等待向量化嵌入/入库"、"已入库可检索"。
excluded(已排除) 为兼容旧数据的独立状态。
"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ...chunking.ai_splitter import _SYSTEM_PROMPT, split_markdown_ai
from ...chunking.splitter import estimate_tokens, split_recursively
from ...core.db import get_db
from ...db.models import Chunk, Document, User, VectorEntry, chunk_tags
from ...schemas import (
    AutoChunkResult,
    ChunkBatchRequest,
    ChunkBatchResult,
    ChunkCreate,
    ChunkOptions,
    ChunkOut,
    ChunkUpdate,
    DefaultPromptResult,
    FacetItem,
    SubdivideRequest,
    SubdivideResult,
)
from ..deps import get_current_user

router = APIRouter(prefix="/documents", tags=["chunks"])
chunk_router = APIRouter(prefix="/chunks", tags=["chunks"])


async def _get_owned_document(doc_id: int, user: User, db: AsyncSession) -> Document:
    doc = await db.get(Document, doc_id)
    if doc is None or doc.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")
    return doc


async def _get_owned_chunk(chunk_id: int, user: User, db: AsyncSession) -> Chunk:
    chunk = await db.get(Chunk, chunk_id)
    if chunk is None or chunk.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Chunk not found")
    return chunk


async def _collect_existing_sections(doc: Document, user: User, db: AsyncSession) -> list[str]:
    """收集当前知识库已有所属标签（section），count>=3 视为可信统一标签。

    优先限定为文档所属文献库；旧数据无 library_id 时退化为该用户全部分块。
    目的：统一多篇论文的所属标签，避免各论文各自标题导致碎片化标签。
    """
    stmt = (
        select(Chunk.section, func.count(Chunk.id))
        .join(Document, Chunk.document_id == Document.id)
        .where(
            Document.user_id == user.id,
            Chunk.section.is_not(None),
            func.trim(Chunk.section) != "",
        )
        .group_by(Chunk.section)
    )
    if doc.library_id is not None:
        stmt = stmt.where(Document.library_id == doc.library_id)
    rows = (await db.execute(stmt)).all()
    return [r.strip() for r, c in rows if r and r.strip() and c >= 3]


@router.get("/{doc_id}/chunks", response_model=list[ChunkOut])
async def list_chunks(
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    await _get_owned_document(doc_id, user, db)
    rows = (
        await db.execute(
            select(Chunk)
            .where(Chunk.document_id == doc_id, Chunk.user_id == user.id)
            .order_by(Chunk.seq, Chunk.id)
        )
    ).scalars().all()
    return [ChunkOut.model_validate(c) for c in rows]


@router.post("/{doc_id}/chunks/auto", response_model=AutoChunkResult)
async def auto_chunk(
    doc_id: int,
    req: ChunkOptions | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """AI 智能分块：AI 阅读解析结果（Markdown）按语义精细分片，过滤页眉页脚等噪音。

    - 支持前端「设置」参数：块大小（chunk_size）/ 重叠（overlap）/ 模式（auto|ai|rule）
    - section 优先映射当前知识库已有可信标签（count>=3），否则用默认标准标签集统一
    - 未配置 LLM / AI 分块失败 / 覆盖不足时自动回退为按章节规则分块（mode="rule"）
    - 幂等策略：先删除该文档全部 auto 块，再按当前解析结果重建
    """
    doc = await _get_owned_document(doc_id, user, db)
    if not doc.parsed_md_path:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "文档尚未解析，无法自动分块")
    path = Path(doc.parsed_md_path)
    if not path.exists():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "解析结果文件缺失，请重新解析")

    options = req or ChunkOptions()
    existing_sections = await _collect_existing_sections(doc, user, db)
    md = path.read_text(encoding="utf-8")
    result = await split_markdown_ai(md, options=options, existing_sections=existing_sections)
    items = result["chunks"]
    if not items:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "解析结果为空，无法分块")

    await db.execute(
        delete(Chunk).where(Chunk.document_id == doc.id, Chunk.user_id == user.id, Chunk.source == "auto")
    )
    for it in items:
        db.add(
            Chunk(
                document_id=doc.id,
                user_id=user.id,
                content=it["content"],
                token_count=it["token_count"],
                seq=it["seq"],
                source="auto",
                status="draft",
                char_start=it["char_start"],
                char_end=it["char_end"],
                section=it.get("section"),
            )
        )
    await db.commit()

    rows = (
        await db.execute(
            select(Chunk)
            .where(Chunk.document_id == doc.id, Chunk.user_id == user.id)
            .order_by(Chunk.seq, Chunk.id)
        )
    ).scalars().all()
    return AutoChunkResult(
        mode=result["mode"],
        chunks=[ChunkOut.model_validate(c) for c in rows],
        cleaned_chars=result["cleaned_chars"],
        skipped_lines=result["skipped_lines"],
        note=result.get("note"),
    )


@router.post("/{doc_id}/chunks", response_model=ChunkOut, status_code=status.HTTP_201_CREATED)
async def create_chunk(
    doc_id: int,
    req: ChunkCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """手动创建分块（阅读器圈选 / 解析结果圈选 / 面板新增）。"""
    doc = await _get_owned_document(doc_id, user, db)
    last_seq = (
        await db.execute(select(func.max(Chunk.seq)).where(Chunk.document_id == doc.id))
    ).scalar()
    chunk = Chunk(
        document_id=doc.id,
        user_id=user.id,
        content=req.content,
        token_count=estimate_tokens(req.content),
        seq=(last_seq or 0) + 1,
        source=req.source,
        status=req.status,
        page_index=req.page_index,
        section=req.section,
        remark=req.remark,
    )
    db.add(chunk)
    await db.commit()
    await db.refresh(chunk)
    return ChunkOut.model_validate(chunk)


@router.post("/{doc_id}/chunks/{chunk_id}/subdivide", response_model=SubdivideResult)
async def subdivide_chunk(
    doc_id: int,
    chunk_id: int,
    req: SubdivideRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """对已有分块做二次细粒度分块（递归切分：段落/行/句子/从句，断点均落在标点后）。

    - 子块继承母块的基本属性（所属/备注/页码/标签），source=sub，状态默认 to_embed（待嵌入）
    - 每个子块头部追加母块（章节）上下文元信息
    - 记录母子关系 parent_id，图谱中显示关联边
    - 拆分成功后母块自动置为 excluded（避免内容重复嵌入），并清除母块已有向量
    """
    doc = await _get_owned_document(doc_id, user, db)
    parent = await _get_owned_chunk(chunk_id, user, db)
    if parent.document_id != doc.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "分块不属于该文档")
    if parent.parent_id is not None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "子块不能再次细分，请选择母块")
    has_children = (
        await db.execute(
            select(func.count(Chunk.id)).where(Chunk.parent_id == parent.id)
        )
    ).scalar()
    if has_children:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "该分块已拆分为子块，不能重复细分")

    pieces = split_recursively(parent.content, chunk_size=req.chunk_size, overlap=req.overlap)
    if len(pieces) <= 1:
        return SubdivideResult(parent=ChunkOut.model_validate(parent), children=[])

    # 上下文元信息头（追加在每个子块头部）
    ctx_parts: list[str] = []
    if doc.title:
        ctx_parts.append(f"文档：{doc.title}")
    if parent.section and parent.section.strip():
        ctx_parts.append(f"所属：{parent.section.strip()}")
    prefix = f"【{' | '.join(ctx_parts)}】\n" if ctx_parts else ""

    last_seq = (
        await db.execute(select(func.max(Chunk.seq)).where(Chunk.document_id == doc.id))
    ).scalar() or 0

    parent_tags = (
        await db.execute(
            select(chunk_tags.tag_id).where(chunk_tags.chunk_id == parent.id)
        )
    ).scalars().all()

    children: list[Chunk] = []
    for i, p in enumerate(pieces, start=1):
        content = prefix + p["content"]
        child = Chunk(
            document_id=doc.id,
            user_id=user.id,
            content=content,
            token_count=estimate_tokens(content),
            seq=last_seq + i,
            source="sub",                      # 子分块
            status="to_embed",                 # 待嵌入
            page_index=parent.page_index,
            char_start=(parent.char_start or 0) + p["char_start"],
            char_end=(parent.char_start or 0) + p["char_end"],
            section=parent.section,
            remark=parent.remark,
            parent_id=parent.id,               # 母子关系
        )
        db.add(child)
        await db.flush()
        for tag_id in parent_tags:
            db.add(chunk_tags(chunk_id=child.id, tag_id=tag_id))
        children.append(child)

    # 母块拆分后排除，避免内容重复嵌入；并清除母块已有向量
    parent.status = "excluded"
    await db.execute(delete(VectorEntry).where(VectorEntry.chunk_id == parent.id))
    await db.commit()
    for c in children:
        await db.refresh(c)
    await db.refresh(parent)

    return SubdivideResult(
        parent=ChunkOut.model_validate(parent),
        children=[ChunkOut.model_validate(c) for c in children],
    )


@chunk_router.patch("/{chunk_id}", response_model=ChunkOut)
async def update_chunk(
    chunk_id: int,
    req: ChunkUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    chunk = await _get_owned_chunk(chunk_id, user, db)
    data = req.model_dump(exclude_unset=True)
    if data.get("content") is not None:
        data["token_count"] = estimate_tokens(data["content"])
    for k, v in data.items():
        setattr(chunk, k, v)
    await db.commit()
    await db.refresh(chunk)
    return ChunkOut.model_validate(chunk)


@chunk_router.delete("/{chunk_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_chunk(
    chunk_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    chunk = await _get_owned_chunk(chunk_id, user, db)
    # 级联删除：母块删除时一并删除其子分块（含向量）
    child_ids = (
        await db.execute(select(Chunk.id).where(Chunk.parent_id == chunk.id))
    ).scalars().all()
    if child_ids:
        await db.execute(delete(VectorEntry).where(VectorEntry.chunk_id.in_(child_ids)))
        await db.execute(delete(Chunk).where(Chunk.id.in_(child_ids)))
    await db.execute(delete(VectorEntry).where(VectorEntry.chunk_id == chunk.id))
    await db.delete(chunk)
    await db.commit()


@chunk_router.get("/default-prompt", response_model=DefaultPromptResult)
async def chunk_default_prompt():
    """返回智能分块当前生效的默认系统提示词，供前端「设置」面板展示并作为定制基线。"""
    return DefaultPromptResult(system_prompt=_SYSTEM_PROMPT)


@chunk_router.post("/batch", response_model=ChunkBatchResult)
async def batch_chunks(
    req: ChunkBatchRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """分块批处理（全选 / 多选）：

    - 提供 status：批量更新状态（草稿 / 待嵌入 / 已入库 / 已排除）
    - 不提供 status：批量删除（级联删除子分块与向量，与单块删除一致）
    """
    ids = list(dict.fromkeys(req.ids))
    rows = (
        await db.execute(
            select(Chunk).where(Chunk.id.in_(ids), Chunk.user_id == user.id)
        )
    ).scalars().all()
    owned = [c.id for c in rows]
    if not owned:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到可操作的分块")

    if req.status is not None:
        await db.execute(
            update(Chunk)
            .where(Chunk.id.in_(owned))
            .values(status=req.status, updated_at=func.now())
        )
        await db.commit()
        return ChunkBatchResult(ids=owned, updated=len(owned))

    # 批量删除：选中块的子分块一并级联删除（含向量）
    all_ids = set(owned)
    child_ids = (
        await db.execute(select(Chunk.id).where(Chunk.parent_id.in_(all_ids)))
    ).scalars().all()
    all_ids |= set(child_ids)
    if all_ids:
        await db.execute(
            delete(VectorEntry).where(VectorEntry.chunk_id.in_(list(all_ids)))
        )
        await db.execute(delete(Chunk).where(Chunk.id.in_(list(all_ids))))
    await db.commit()
    return ChunkBatchResult(ids=sorted(all_ids), deleted=len(all_ids))


@chunk_router.get("/sections", response_model=list[FacetItem])
async def list_chunk_sections(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """当前用户所有分块的「所属」值（去重，按使用次数排序），供所属输入自动补全。"""
    rows = (
        await db.execute(
            select(Chunk.section, func.count(Chunk.id))
            .where(
                Chunk.user_id == user.id,
                Chunk.section.is_not(None),
                func.trim(Chunk.section) != "",
            )
            .group_by(Chunk.section)
            .order_by(func.count(Chunk.id).desc(), Chunk.section)
            .limit(100)
        )
    ).all()
    return [
        FacetItem(name=r.strip(), count=c)
        for r, c in rows
        if r and r.strip()
    ]


@chunk_router.get("/search", response_model=list[ChunkOut])
async def search_chunks(
    q: str = Query(..., min_length=1, max_length=200),
    doc_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """关键词检索分块（命中 content / section / remark），可按文档限定。"""
    stmt = select(Chunk).where(Chunk.user_id == user.id)
    if doc_id is not None:
        await _get_owned_document(doc_id, user, db)
        stmt = stmt.where(Chunk.document_id == doc_id)
    like = f"%{q}%"
    stmt = stmt.where(
        or_(
            Chunk.content.ilike(like),
            Chunk.section.ilike(like),
            Chunk.remark.ilike(like),
        )
    )
    stmt = stmt.order_by(Chunk.updated_at.desc()).limit(limit)
    rows = (await db.execute(stmt)).scalars().all()
    return [ChunkOut.model_validate(c) for c in rows]
