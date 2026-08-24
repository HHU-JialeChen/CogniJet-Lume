"""文档跨库复制 / 剪切。

将指定论文的完整信息复制到另一个库：
元信息、原始文件、解析产物、研究方向/数据集/作者/标签（用户级字典按名复用）、
分片（含母块-子块 parent 映射）、嵌入向量（VectorEntry 原样复制，无需重新调用嵌入 API）、
标注与笔记。

判重规则：目标库中已存在相同论文则跳过——DOI 非空且相同，或标题（归一化后）相同。
"""
from __future__ import annotations

import asyncio
import re
import shutil
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ...core.config import get_settings
from ...core.db import get_db
from ...db.models import (
    Annotation,
    Author,
    Chunk,
    Dataset,
    Direction,
    Document,
    Library,
    Note,
    Tag,
    VectorEntry,
)
from ..deps import get_current_user

router = APIRouter(prefix="/documents", tags=["documents"])


class TransferRequest(BaseModel):
    source_library_id: int
    target_library_id: int
    document_ids: list[int] = Field(min_length=1)
    mode: Literal["copy", "move"] = "copy"


class TransferItem(BaseModel):
    document_id: int
    title: str | None = None
    status: Literal["copied", "skipped", "failed"]
    reason: str | None = None
    target_document_id: int | None = None


class TransferResult(BaseModel):
    mode: str
    source_library_id: int
    target_library_id: int
    copied: list[TransferItem]
    skipped: list[TransferItem]
    failed: list[TransferItem]


def _norm(s: str | None) -> str:
    """标题/DOI 归一化，用于判重。"""
    return re.sub(r"\s+", " ", (s or "").strip()).lower()


async def _get_owned_library(library_id: int, user_id: int, db: AsyncSession) -> Library:
    lib = await db.get(Library, library_id)
    if lib is None or lib.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Library not found")
    return lib


async def _copy_file(src: str, target_dir: Path) -> str | None:
    """复制单个文件到目标目录；源缺失返回 None；同名自动加 (n) 后缀。"""
    src_path = Path(src)
    if not src_path.exists() or not src_path.is_file():
        return None
    target_dir.mkdir(parents=True, exist_ok=True)
    candidate = target_dir / src_path.name
    i = 1
    while candidate.exists():
        candidate = target_dir / f"{src_path.stem}({i}){src_path.suffix}"
        i += 1
    await asyncio.to_thread(shutil.copy2, src_path, candidate)
    return str(candidate)


async def _get_or_create_dict_entry(
    db: AsyncSession, model: type, user_id: int, name: str, color: str | None = None
) -> int:
    """用户级字典（方向/数据集/作者/标签）按名复用；不存在则创建。"""
    row = (
        await db.execute(select(model.id).where(model.user_id == user_id, model.name == name))
    ).scalar_one_or_none()
    if row is not None:
        return row
    kwargs: dict = {"user_id": user_id, "name": name}
    if color is not None:
        kwargs["color"] = color
    obj = model(**kwargs)
    db.add(obj)
    await db.flush()
    return obj.id


async def _transfer_one(
    db: AsyncSession,
    user,
    src: Document,
    target_lib_id: int,
    settings,
) -> Document | None:
    """复制单篇论文到目标库，返回新文档（成功时已在会话中，未提交）。"""
    upload_dir = settings.upload_dir / f"{user.id}" / f"{target_lib_id}"

    # 1) 复制磁盘文件（PDF 与解析产物）；源文件缺失时沿用原路径（可容忍，下载会 404）
    new_storage = await _copy_file(src.storage_path, upload_dir)
    new_md = None
    if src.parsed_md_path:
        new_md = await _copy_file(src.parsed_md_path, upload_dir)

    # 2) 先解析复数元信息的字典对象（_get_or_create_dict_entry 内部可能 flush，
    #    此时尚未创建 new_doc，避免后续访问未加载集合触发同步 lazy load）
    direction_objs: list[Direction] = []
    for name in src.direction:
        if not name:
            continue
        eid = await _get_or_create_dict_entry(db, Direction, user.id, name)
        direction_objs.append(await db.get(Direction, eid))
    dataset_objs: list[Dataset] = []
    for name in src.dataset:
        if not name:
            continue
        eid = await _get_or_create_dict_entry(db, Dataset, user.id, name)
        dataset_objs.append(await db.get(Dataset, eid))
    author_objs: list[Author] = []
    for name in [a["name"] for a in src.authors]:
        if not name:
            continue
        eid = await _get_or_create_dict_entry(db, Author, user.id, name)
        author_objs.append(await db.get(Author, eid))
    doc_tag_objs: list[Tag] = []
    for t in src.tag_items:
        eid = await _get_or_create_dict_entry(db, Tag, user.id, t.name, t.color)
        doc_tag_objs.append(await db.get(Tag, eid))

    # 3) 新文档（元信息照抄；transient 阶段一次性挂接关系，集合为纯内存操作）
    new_doc = Document(
        library_id=target_lib_id,
        user_id=user.id,
        title=src.title,
        abstract=src.abstract,
        journal=src.journal,
        year=src.year,
        doi=src.doi,
        isbn=src.isbn,
        url=src.url,
        cite_key=src.cite_key,
        filename=src.filename,
        storage_path=new_storage or src.storage_path,
        mime=src.mime,
        size=src.size,
        page_count=src.page_count,
        parse_status=src.parse_status,
        parsed_md_path=new_md or src.parsed_md_path,
        parse_error=src.parse_error,
        parse_progress=src.parse_progress,
        kb_status="none",
        chunk_count=0,
    )
    db.add(new_doc)
    new_doc.directions.extend(direction_objs)
    new_doc.datasets.extend(dataset_objs)
    new_doc.author_items.extend(author_objs)
    new_doc.tag_items.extend(doc_tag_objs)
    await db.flush()  # 生成新 id

    # 4) 分片 + 向量（原样复制，无需重新嵌入）
    chunk_id_map: dict[int, int] = {}
    if src.chunks:
        vec_rows = (
            (
                await db.execute(
                    select(VectorEntry).where(VectorEntry.chunk_id.in_([c.id for c in src.chunks]))
                )
            )
            .scalars()
            .all()
        )
        vec_by_chunk = {v.chunk_id: v for v in vec_rows}
        for c in src.chunks:
            # 分块标签对象先收集（字典获取可能 flush，此时本 chunk 尚未 add）
            chunk_tag_objs: list[Tag] = []
            for t in c.tags:
                eid = await _get_or_create_dict_entry(db, Tag, user.id, t.name, t.color)
                chunk_tag_objs.append(await db.get(Tag, eid))
            new_chunk = Chunk(
                document_id=new_doc.id,
                user_id=user.id,
                content=c.content,
                token_count=c.token_count,
                seq=c.seq,
                source=c.source,
                status=c.status,
                page_index=c.page_index,
                char_start=c.char_start,
                char_end=c.char_end,
                section=c.section,
                remark=c.remark,
                vector_id=c.vector_id,
            )
            db.add(new_chunk)
            new_chunk.tags.extend(chunk_tag_objs)  # transient 阶段挂接，无 IO
            await db.flush()
            chunk_id_map[c.id] = new_chunk.id
            # 嵌入向量原样复制
            vec = vec_by_chunk.get(c.id)
            if vec is not None:
                db.add(
                    VectorEntry(
                        library_id=target_lib_id,
                        document_id=new_doc.id,
                        chunk_id=new_chunk.id,
                        user_id=user.id,
                        document_title=new_doc.title,
                        seq=new_chunk.seq,
                        source=new_chunk.source,
                        page_index=new_chunk.page_index,
                        char_start=new_chunk.char_start,
                        char_end=new_chunk.char_end,
                        section=new_chunk.section,
                        remark=new_chunk.remark,
                        token_count=new_chunk.token_count,
                        content=new_chunk.content,
                        model=vec.model,
                        dimensions=vec.dimensions,
                        vector=vec.vector,
                    )
                )
        # 母块-子块 parent 映射
        for c in src.chunks:
            if c.parent_id and c.parent_id in chunk_id_map:
                new_child = await db.get(Chunk, chunk_id_map[c.id])
                new_child.parent_id = chunk_id_map[c.parent_id]
        new_doc.chunk_count = len(src.chunks)
        new_doc.kb_status = "ready" if any(c.status == "stored" for c in src.chunks) else "none"

    # 5) 标注 + 笔记（含 target 映射）
    ann_id_map: dict[int, int] = {}
    for a in src.annotations:
        new_a = Annotation(
            document_id=new_doc.id,
            user_id=user.id,
            kind=a.kind,
            page_index=a.page_index,
            rects=a.rects,
            text=a.text,
            note=a.note,
            color=a.color,
        )
        db.add(new_a)
        await db.flush()
        ann_id_map[a.id] = new_a.id

    notes = (
        (
            await db.execute(
                select(Note).where(Note.document_id == src.id, Note.user_id == user.id)
            )
        )
        .scalars()
        .all()
    )
    for n in notes:
        if n.target_type == "document":
            target_id = new_doc.id
        elif n.target_type == "annotation":
            target_id = ann_id_map.get(n.target_id) if n.target_id is not None else None
        elif n.target_type == "chunk":
            target_id = chunk_id_map.get(n.target_id) if n.target_id is not None else None
        else:
            continue
        db.add(
            Note(
                document_id=new_doc.id,
                user_id=user.id,
                target_type=n.target_type,
                target_id=target_id,
                content=n.content,
            )
        )

    return new_doc


@router.post("/transfer", response_model=TransferResult)
async def transfer_documents(
    req: TransferRequest,
    db: AsyncSession = Depends(get_db),
    user=Depends(get_current_user),
):
    """批量复制/剪切论文到目标库；目标库已存在相同论文则跳过。"""
    if req.source_library_id == req.target_library_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "目标库不能与源库相同")
    await _get_owned_library(req.source_library_id, user.id, db)
    await _get_owned_library(req.target_library_id, user.id, db)

    # 源文档（预加载全部关联）
    src_docs = (
        (
            await db.execute(
                select(Document)
                .where(
                    Document.id.in_(req.document_ids),
                    Document.library_id == req.source_library_id,
                    Document.user_id == user.id,
                )
                .options(
                    selectinload(Document.directions),
                    selectinload(Document.datasets),
                    selectinload(Document.author_items),
                    selectinload(Document.tag_items),
                    selectinload(Document.chunks).selectinload(Chunk.tags),
                    selectinload(Document.annotations),
                )
            )
        )
        .scalars()
        .all()
    )
    if not src_docs:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "源库中未找到指定论文")

    # 目标库判重索引（DOI 或标题）
    target_docs = (
        await db.execute(select(Document).where(Document.library_id == req.target_library_id))
    ).scalars().all()
    by_doi = {_norm(d.doi): d.id for d in target_docs if d.doi}
    by_title = {_norm(d.title): d.id for d in target_docs if d.title}

    def _is_dup(doc: Document) -> bool:
        if doc.doi and _norm(doc.doi) in by_doi:
            return True
        t = _norm(doc.title)
        return bool(t) and t in by_title

    settings = get_settings()
    copied: list[TransferItem] = []
    skipped: list[TransferItem] = []
    failed: list[TransferItem] = []

    for doc in src_docs:
        if _is_dup(doc):
            skipped.append(
                TransferItem(
                    document_id=doc.id,
                    title=doc.title,
                    status="skipped",
                    reason="目标库已存在相同论文",
                )
            )
            continue
        try:
            async with db.begin_nested():
                new_doc = await _transfer_one(db, user, doc, req.target_library_id, settings)
            copied.append(
                TransferItem(
                    document_id=doc.id,
                    title=doc.title,
                    status="copied",
                    target_document_id=new_doc.id if new_doc else None,
                )
            )
        except Exception as e:  # noqa: BLE001 - 单篇失败不影响其他
            failed.append(
                TransferItem(
                    document_id=doc.id,
                    title=doc.title,
                    status="failed",
                    reason=str(e)[:200],
                )
            )

    # 剪切：复制成功后删除源库论文（含文件与全部关联，级联清理）
    if req.mode == "move":
        for doc in src_docs:
            if doc.id not in [c.document_id for c in copied]:
                continue
            try:
                for p in (doc.storage_path, doc.parsed_md_path):
                    if p:
                        Path(p).unlink(missing_ok=True)
                await db.delete(doc)
            except Exception as e:  # noqa: BLE001
                failed.append(
                    TransferItem(
                        document_id=doc.id,
                        title=doc.title,
                        status="failed",
                        reason=f"复制成功但源库删除失败：{e}",
                    )
                )

    await db.commit()
    return TransferResult(
        mode=req.mode,
        source_library_id=req.source_library_id,
        target_library_id=req.target_library_id,
        copied=copied,
        skipped=skipped,
        failed=failed,
    )
