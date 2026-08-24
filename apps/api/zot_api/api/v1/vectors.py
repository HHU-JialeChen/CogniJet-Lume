"""向量库路由：嵌入（阿里云百炼）/ 向量库查询 / 清空。

- POST  /libraries/{id}/embed      对勾选论文中"待嵌入"分块执行嵌入并入库
- GET   /libraries/{id}/vectors    向量库概览 + 条目（原始块信息 + 向量）
- DELETE/libraries/{id}/vectors    清空当前库向量库（分块回退为待嵌入）
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ...core.db import get_db
from ...core.embeddings import API_BATCH_LIMIT, embed_texts, get_embedding_config
from ...db.models import Chunk, Document, Library, User, VectorEntry
from ...schemas import EmbedRequest, EmbedResult, VectorEntryOut, VectorStoreInfo
from ..deps import get_current_user

router = APIRouter(prefix="/libraries", tags=["vectors"])


async def _get_owned_library(library_id: int, user: User, db: AsyncSession) -> Library:
    lib = await db.get(Library, library_id)
    if lib is None or lib.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "文献库不存在")
    return lib


@router.post("/{library_id}/embed", response_model=EmbedResult)
async def embed_library_chunks(
    library_id: int,
    req: EmbedRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """对勾选论文（document_ids）中 status=to_embed 的分块执行嵌入，写入当前库向量库。

    - 空 document_ids 表示当前库全部论文。
    - 已有向量条目的分块自动跳过（不重复计费），重复点击幂等。
    """
    lib = await _get_owned_library(library_id, user, db)

    # 1. 确定目标论文（校验归属）
    if req.document_ids:
        owned = (
            await db.execute(
                select(Document.id).where(
                    Document.library_id == lib.id,
                    Document.id.in_(req.document_ids),
                )
            )
        ).scalars().all()
        if not owned:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "所选论文不存在或不属于当前文献库")
        doc_ids = list(owned)
    else:
        doc_ids = (
            await db.execute(
                select(Document.id)
                .where(Document.library_id == lib.id)
                .order_by(Document.id)
            )
        ).scalars().all()
    if not doc_ids:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "当前文献库没有论文")

    # 2. 收集待嵌入分块
    chunks = (
        await db.execute(
            select(Chunk)
            .where(
                Chunk.document_id.in_(doc_ids),
                Chunk.user_id == user.id,
                Chunk.status == "to_embed",
            )
            .order_by(Chunk.document_id, Chunk.seq)
        )
    ).scalars().all()
    if not chunks:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "所选论文中没有「待嵌入」状态的分块"
        )

    config = get_embedding_config()
    if config is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "未配置嵌入 API Key（EMBEDDING_API_KEY），请先在 AI 设置中配置",
        )

    # 3. 已有向量条目（幂等跳过）
    exist_map = {
        e.chunk_id: e
        for e in (
            await db.execute(
                select(VectorEntry).where(
                    VectorEntry.library_id == lib.id,
                    VectorEntry.chunk_id.in_([c.id for c in chunks]),
                )
            )
        ).scalars()
    }
    to_embed = [c for c in chunks if c.id not in exist_map]
    skipped = len(chunks) - len(to_embed)

    if not to_embed:
        return EmbedResult(
            total=len(chunks),
            embedded=0,
            skipped=skipped,
            failed=0,
            model=config.model,
            dimensions=config.dimensions,
        )

    # 4. 逐文档逐批嵌入：按论文顺序推进，完成一个文档落库一个；
    #    单个文档分块过多时按 API_BATCH_LIMIT 拆小批，每批成功即更新分块状态，
    #    失败批次记录错误后继续后续批次/文档，不整体回滚。
    doc_map = {
        d.id: d.title or d.filename
        for d in (
            await db.execute(select(Document).where(Document.id.in_(doc_ids)))
        ).scalars()
    }
    groups: dict[int, list[Chunk]] = {}
    for c in to_embed:
        groups.setdefault(c.document_id, []).append(c)

    errors: list[str] = []
    embedded_total = 0
    failed_total = 0

    for doc_id in doc_ids:
        group = groups.get(doc_id)
        if not group:
            continue
        doc_title = doc_map.get(doc_id, f"文档#{doc_id}")
        doc_ok_batches = 0
        for i in range(0, len(group), API_BATCH_LIMIT):
            sub = group[i : i + API_BATCH_LIMIT]
            try:
                vectors = await embed_texts([c.content for c in sub], config, text_type="document")
            except Exception as e:  # noqa: BLE001 - 网络/限流等外部错误，记录后继续
                failed_total += len(sub)
                errors.append(f"文档「{doc_title}」第 {i // API_BATCH_LIMIT + 1} 批嵌入失败：{e}")
                continue
            entries: list[tuple[Chunk, VectorEntry]] = []
            for c, vec in zip(sub, vectors):
                entry = VectorEntry(
                    library_id=lib.id,
                    document_id=c.document_id,
                    chunk_id=c.id,
                    user_id=user.id,
                    document_title=doc_map.get(c.document_id),
                    seq=c.seq,
                    source=c.source,
                    page_index=c.page_index,
                    char_start=c.char_start,
                    char_end=c.char_end,
                    section=c.section,
                    remark=c.remark,
                    token_count=c.token_count,
                    content=c.content,
                    model=config.model,
                    dimensions=config.dimensions,
                    vector=vec,
                )
                db.add(entry)
                entries.append((c, entry))
            await db.flush()  # 生成 entry.id
            for c, entry in entries:
                c.status = "stored"
                c.vector_id = str(entry.id)
            await db.commit()  # 该批立即落库，失败不影响已完成批次
            embedded_total += len(sub)
            doc_ok_batches += 1
        # 该文档只要有成功批次即标记为可检索
        if doc_ok_batches > 0:
            await db.execute(
                update(Document)
                .where(Document.id == doc_id, Document.library_id == lib.id)
                .values(kb_status="ready")
            )
            await db.commit()

    return EmbedResult(
        total=len(chunks),
        embedded=embedded_total,
        skipped=skipped,
        failed=failed_total,
        errors=errors,
        model=config.model,
        dimensions=config.dimensions,
    )


@router.get("/{library_id}/vectors", response_model=VectorStoreInfo)
async def get_vector_store(
    library_id: int,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """返回当前库向量库概览与条目（按更新时间倒序）。"""
    lib = await _get_owned_library(library_id, user, db)

    total_entries = (
        await db.execute(
            select(func.count()).select_from(VectorEntry).where(VectorEntry.library_id == lib.id)
        )
    ).scalar_one()
    agg = (
        await db.execute(
            select(
                func.count(func.distinct(VectorEntry.document_id)),
                func.coalesce(func.sum(VectorEntry.token_count), 0),
                func.max(VectorEntry.updated_at),
            ).where(VectorEntry.library_id == lib.id)
        )
    ).one()
    doc_count, total_tokens, updated_at = agg

    rows = (
        await db.execute(
            select(VectorEntry)
            .where(VectorEntry.library_id == lib.id)
            .order_by(VectorEntry.updated_at.desc(), VectorEntry.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    cfg = get_embedding_config()
    model = rows[0].model if rows else (cfg.model if cfg else "text-embedding-v3")
    dimensions = rows[0].dimensions if rows else (cfg.dimensions if cfg else 1024)

    return VectorStoreInfo(
        library_id=lib.id,
        library_name=lib.name,
        model=model,
        dimensions=dimensions,
        total_entries=total_entries,
        total_tokens=int(total_tokens or 0),
        document_count=doc_count,
        chunk_count=total_entries,
        updated_at=updated_at,
        entries=[VectorEntryOut.model_validate(e) for e in rows],
    )


@router.delete("/{library_id}/vectors", status_code=status.HTTP_204_NO_CONTENT)
async def clear_vector_store(
    library_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """清空当前库向量库，并将相关分块状态回退为「待嵌入」。"""
    lib = await _get_owned_library(library_id, user, db)
    chunk_ids = (
        await db.execute(
            select(VectorEntry.chunk_id).where(VectorEntry.library_id == lib.id)
        )
    ).scalars().all()
    if chunk_ids:
        await db.execute(
            update(Chunk)
            .where(Chunk.id.in_(chunk_ids), Chunk.user_id == user.id)
            .values(status="to_embed", vector_id=None)
        )
        await db.execute(
            update(Document)
            .where(Document.library_id == lib.id)
            .values(kb_status="none")
        )
    await db.execute(delete(VectorEntry).where(VectorEntry.library_id == lib.id))
    await db.commit()
