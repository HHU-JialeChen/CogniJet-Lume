"""文档路由：PDF 上传、列表、详情、元信息编辑、解析产物查看、删除。"""
from __future__ import annotations

from pathlib import Path

import aiofiles
from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ...core.config import get_settings
from ...core.db import get_db
from ...db.models import Author, Chunk, Dataset, Direction, Document, Library, Tag, User
from ...schemas import DocumentListOut, DocumentOut, DocumentUpdate
from ..deps import get_current_user

router = APIRouter(prefix="/documents", tags=["documents"])

ALLOWED_EXTENSIONS = {".pdf", ".docx", ".doc", ".md", ".txt", ".pptx", ".xlsx", ".html"}
MAX_FILE_SIZE = 200 * 1024 * 1024  # MinerU 单文件上限 200MB


async def _get_owned_document(doc_id: int, user: User, db: AsyncSession) -> Document:
    doc = await db.get(Document, doc_id)
    if doc is None or doc.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")
    return doc


async def _chunk_stats(
    db: AsyncSession, user: User, doc_ids: list[int]
) -> dict[int, dict[str, int]]:
    """按文档统计各状态分块数，返回 {doc_id: {status: count}}（一次查询，无 N+1）。"""
    if not doc_ids:
        return {}
    rows = (
        await db.execute(
            select(Chunk.document_id, Chunk.status, func.count(Chunk.id))
            .where(
                Chunk.document_id.in_(doc_ids),
                Chunk.user_id == user.id,
            )
            .group_by(Chunk.document_id, Chunk.status)
        )
    ).all()
    stats: dict[int, dict[str, int]] = {}
    for doc_id, st, cnt in rows:
        stats.setdefault(doc_id, {})[st] = cnt
    return stats


def _fill_chunk_stats(doc: Document, stats: dict[str, int]) -> DocumentOut:
    """实时计算分块总数/草稿/待嵌入/已入库（DB 冗余字段 chunk_count 从不维护，须实时统计）。"""
    out = DocumentOut.model_validate(doc)
    out.chunk_count = sum(stats.values())
    out.chunk_draft_count = stats.get("draft", 0)
    out.chunk_to_embed_count = stats.get("to_embed", 0)
    out.chunk_stored_count = stats.get("stored", 0)
    return out


@router.get("", response_model=DocumentListOut)
async def list_documents(
    library_id: int | None = Query(default=None),
    q: str | None = Query(default=None, description="标题/作者/方向/数据集/标签模糊搜索"),
    parse_status: str | None = Query(default=None),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    conds = [Document.user_id == user.id]
    if library_id is not None:
        conds.append(Document.library_id == library_id)
    if parse_status is not None:
        conds.append(Document.parse_status == parse_status)
    if q:
        like = f"%{q}%"
        conds.append(
            or_(
                Document.title.ilike(like),
                Document.filename.ilike(like),
                Document.directions.any(Direction.name.ilike(like)),
                Document.datasets.any(Dataset.name.ilike(like)),
                Document.author_items.any(Author.name.ilike(like)),
                Document.tag_items.any(Tag.name.ilike(like)),
            )
        )
    total = (await db.execute(select(func.count(Document.id)).where(*conds))).scalar_one()
    rows = (
        await db.execute(
            select(Document)
            .where(*conds)
            .order_by(Document.created_at.desc())
            .offset(offset)
            .limit(limit)
        )
    ).scalars().all()
    # 实时统计每个文档的分块总数 / 待嵌入 / 已入库（一次查询，无 N+1）
    stats = await _chunk_stats(db, user, [d.id for d in rows])
    items = [_fill_chunk_stats(d, stats.get(d.id, {})) for d in rows]
    return DocumentListOut(items=items, total=total)


@router.post("", response_model=DocumentOut, status_code=status.HTTP_201_CREATED)
async def upload_document(
    file: UploadFile = File(...),
    library_id: int = Form(...),
    title: str | None = Form(default=None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    settings = get_settings()
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in ALLOWED_EXTENSIONS:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unsupported file type: {suffix}")

    lib = await db.get(Library, library_id)
    if lib is None or lib.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Library not found")

    # 落盘（先写临时文件，避免半截文件被任务读取）
    safe_name = Path(file.filename or "unnamed").name
    dest = settings.upload_dir / f"{user.id}" / f"{library_id}"
    dest.mkdir(parents=True, exist_ok=True)
    tmp_path = dest / f".tmp.{safe_name}"
    size = 0
    async with aiofiles.open(tmp_path, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_FILE_SIZE:
                raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "File too large")
            await out.write(chunk)

    final_path = dest / f"{safe_name}"
    tmp_path.rename(final_path)

    doc = Document(
        library_id=library_id,
        user_id=user.id,
        title=title or Path(safe_name).stem,
        filename=safe_name,
        storage_path=str(final_path),
        mime=file.content_type or "application/octet-stream",
        size=size,
        parse_status="pending",
    )
    db.add(doc)
    await db.commit()
    await db.refresh(doc)

    # 上传后默认不自动解析（避免资源浪费），由用户点击「开始解析」触发
    return DocumentOut.model_validate(doc)


@router.get("/{doc_id}", response_model=DocumentOut)
async def get_document(
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    doc = await _get_owned_document(doc_id, user, db)
    stats = await _chunk_stats(db, user, [doc.id])
    return _fill_chunk_stats(doc, stats.get(doc.id, {}))


async def _sync_items(
    db: AsyncSession, model: type, user_id: int, names: list[str] | None
) -> list:
    """把名称列表同步为「字典表 get-or-create + 集合」：同名条目复用，逐条独立存储。"""
    seen: set[str] = set()
    items: list = []
    for name in (n.strip() for n in (names or []) if n and n.strip()):
        if name in seen:  # 去重：同一论文不允许重复条目（关联表主键约束）
            continue
        seen.add(name)
        stmt = select(model).where(model.user_id == user_id, model.name == name)
        item = (await db.execute(stmt)).scalar_one_or_none()
        if item is None:
            item = model(user_id=user_id, name=name)
            db.add(item)
            await db.flush()
        items.append(item)
    return items


@router.patch("/{doc_id}", response_model=DocumentOut)
async def update_document(
    doc_id: int,
    req: DocumentUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    doc = await _get_owned_document(doc_id, user, db)
    data = req.model_dump(exclude_unset=True)

    # 标量字段直接赋值
    for k in (
        "title", "abstract", "journal", "year", "doi", "isbn", "url", "cite_key",
    ):
        if k in data:
            setattr(doc, k, data[k])

    # 复数条目：整集合替换（新增的字典条目先落库，再重建关联）
    if "direction" in data:
        doc.directions = await _sync_items(db, Direction, user.id, data["direction"])
    if "dataset" in data:
        doc.datasets = await _sync_items(db, Dataset, user.id, data["dataset"])
    if "authors" in data:
        names = (
            [a["name"] for a in data["authors"]]
            if data["authors"] is not None
            else []
        )
        doc.author_items = await _sync_items(db, Author, user.id, names)
    if "tags" in data:
        doc.tag_items = await _sync_items(db, Tag, user.id, data["tags"])

    # 注意：doc 通过 select 查询取回，四个集合由 lazy="selectin" 预加载，
    # 直接整体赋值即可安全重建关联；无需 db.refresh（会过期关系并触发异步懒加载）。
    await db.commit()
    stats = await _chunk_stats(db, user, [doc.id])
    return _fill_chunk_stats(doc, stats.get(doc.id, {}))


@router.delete("/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    doc = await _get_owned_document(doc_id, user, db)
    doc = await _load_doc_for_delete(db, doc.id)
    _unlink_doc_files(doc)
    await db.delete(doc)
    await db.commit()


class BatchDeleteRequest(BaseModel):
    document_ids: list[int] = Field(min_length=1)


class BatchDeleteItem(BaseModel):
    document_id: int
    title: str | None = None
    error: str | None = None


class BatchDeleteResult(BaseModel):
    deleted: list[BatchDeleteItem] = []
    failed: list[BatchDeleteItem] = []


@router.post("/batch-delete", response_model=BatchDeleteResult)
async def batch_delete_documents(
    payload: BatchDeleteRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """批量删除：级联清理分块/向量/标注/笔记/字典关联，并删除磁盘文件与解析产物。

    每篇独立 savepoint 事务，单篇失败不影响其他篇。
    """
    deleted: list[BatchDeleteItem] = []
    failed: list[BatchDeleteItem] = []
    for doc_id in dict.fromkeys(payload.document_ids):  # 去重且保持顺序
        doc = await db.get(Document, doc_id)
        if doc is None or doc.user_id != user.id:
            failed.append(BatchDeleteItem(document_id=doc_id, error="not found"))
            continue
        try:
            async with db.begin_nested():
                doc = await _load_doc_for_delete(db, doc_id)
                _unlink_doc_files(doc)
                await db.delete(doc)
                await db.flush()
            deleted.append(BatchDeleteItem(document_id=doc_id, title=doc.title))
        except Exception as e:  # noqa: BLE001
            failed.append(BatchDeleteItem(document_id=doc_id, error=str(e)))
    await db.commit()
    return BatchDeleteResult(deleted=deleted, failed=failed)


async def _load_doc_for_delete(db: AsyncSession, doc_id: int) -> Document:
    """预加载文档全部关联，避免 db.delete 时触发同步 lazy load（async 会话禁止）。"""
    return (
        await db.execute(
            select(Document)
            .where(Document.id == doc_id)
            .options(
                selectinload(Document.directions),
                selectinload(Document.datasets),
                selectinload(Document.author_items),
                selectinload(Document.tag_items),
                selectinload(Document.annotations),
                selectinload(Document.chunks).selectinload(Chunk.tags),
            )
        )
    ).scalar_one()


def _unlink_doc_files(doc: Document) -> None:
    """删除原始文件与解析产物（markdown），磁盘文件不存在时静默忽略。"""
    for p in (doc.storage_path, doc.parsed_md_path):
        if p:
            try:
                Path(p).unlink(missing_ok=True)
            except OSError:
                pass


class BatchParseRequest(BaseModel):
    document_ids: list[int] = Field(min_length=1)


class BatchParseItem(BaseModel):
    document_id: int
    title: str | None = None


class BatchParseSkipped(BaseModel):
    document_id: int
    title: str | None = None
    reason: str


class BatchParseOut(BaseModel):
    queued: list[BatchParseItem]
    skipped: list[BatchParseSkipped]


@router.post("/batch-parse", response_model=BatchParseOut)
async def batch_trigger_parse(
    req: BatchParseRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """批量触发解析：跳过解析中 / 已解析 / 超过 MinerU 单文件上限（200MB）的文档。"""
    ids = list(dict.fromkeys(req.document_ids))  # 去重保序
    rows = (
        (
            await db.execute(
                select(Document).where(Document.id.in_(ids), Document.user_id == user.id)
            )
        )
        .scalars()
        .all()
    )
    rows.sort(key=lambda d: ids.index(d.id))
    from ...jobs import enqueue

    queued: list[BatchParseItem] = []
    skipped: list[BatchParseSkipped] = []
    for doc in rows:
        if doc.parse_status == "parsing":
            skipped.append(
                BatchParseSkipped(document_id=doc.id, title=doc.title, reason="解析中")
            )
            continue
        if doc.parse_status == "done":
            skipped.append(
                BatchParseSkipped(document_id=doc.id, title=doc.title, reason="已解析")
            )
            continue
        if doc.size > MAX_FILE_SIZE:
            skipped.append(
                BatchParseSkipped(
                    document_id=doc.id,
                    title=doc.title,
                    reason="超过 MinerU 单文件 200MB 上限",
                )
            )
            continue
        await enqueue(db, "PROCESS_DOCUMENT", {"document_id": doc.id})
        queued.append(BatchParseItem(document_id=doc.id, title=doc.title))
    return BatchParseOut(queued=queued, skipped=skipped)


@router.post("/{doc_id}/parse", response_model=DocumentOut)
async def trigger_parse(
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """手动触发解析（上传后默认不自动解析）。解析中时幂等返回。"""
    doc = await _get_owned_document(doc_id, user, db)
    stats = await _chunk_stats(db, user, [doc.id])
    if doc.parse_status == "parsing":
        return _fill_chunk_stats(doc, stats.get(doc.id, {}))
    from ...jobs import enqueue

    await enqueue(db, "PROCESS_DOCUMENT", {"document_id": doc.id})
    return _fill_chunk_stats(doc, stats.get(doc.id, {}))


@router.get("/{doc_id}/file")
async def download_file(
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    doc = await _get_owned_document(doc_id, user, db)
    path = Path(doc.storage_path)
    if not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File missing on disk")
    return FileResponse(path, filename=doc.filename)


@router.get("/{doc_id}/parsed")
async def get_parsed_markdown(
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    doc = await _get_owned_document(doc_id, user, db)
    if not doc.parsed_md_path:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not parsed yet")
    path = Path(doc.parsed_md_path)
    if not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Parsed file missing")
    return FileResponse(path, media_type="text/markdown; charset=utf-8")
