"""文献库路由：树形集合 CRUD。"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ...core.db import get_db
from ...db.models import Chunk, Document, Library, User
from ...schemas import LibraryCreate, LibraryOut, LibraryUpdate
from ..deps import get_current_user

router = APIRouter(prefix="/libraries", tags=["libraries"])


async def _to_out(lib: Library, db: AsyncSession) -> LibraryOut:
    count = (
        await db.execute(select(func.count(Document.id)).where(Document.library_id == lib.id))
    ).scalar_one()
    out = LibraryOut.model_validate(lib)
    out.document_count = count
    return out


@router.get("", response_model=list[LibraryOut])
async def list_libraries(
    db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    rows = (
        await db.execute(
            select(Library).where(Library.user_id == user.id).order_by(Library.name)
        )
    ).scalars().all()
    return [await _to_out(lib, db) for lib in rows]


@router.post("", response_model=LibraryOut, status_code=status.HTTP_201_CREATED)
async def create_library(
    req: LibraryCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if req.parent_id is not None:
        parent = await db.get(Library, req.parent_id)
        if parent is None or parent.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Parent library not found")
    lib = Library(name=req.name, parent_id=req.parent_id, description=req.description, user_id=user.id)
    db.add(lib)
    await db.commit()
    await db.refresh(lib)
    return await _to_out(lib, db)


@router.patch("/{library_id}", response_model=LibraryOut)
async def update_library(
    library_id: int,
    req: LibraryUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    lib = await db.get(Library, library_id)
    if lib is None or lib.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Library not found")
    if req.name is not None:
        lib.name = req.name
    if req.parent_id is not None:
        lib.parent_id = req.parent_id
    if req.description is not None:
        lib.description = req.description
    await db.commit()
    await db.refresh(lib)
    return await _to_out(lib, db)


def _unlink_doc_files(doc: Document) -> None:
    """删除文档原始文件与解析产物，文件不存在时静默忽略。"""
    for p in (doc.storage_path, doc.parsed_md_path):
        if p:
            try:
                Path(p).unlink(missing_ok=True)
            except OSError:
                pass


@router.delete("/{library_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_library(
    library_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    lib = (
        await db.execute(
            select(Library)
            .where(Library.id == library_id)
            .options(
                selectinload(Library.documents).selectinload(Document.chunks).selectinload(Chunk.tags),
                selectinload(Library.documents).selectinload(Document.directions),
                selectinload(Library.documents).selectinload(Document.datasets),
                selectinload(Library.documents).selectinload(Document.author_items),
                selectinload(Library.documents).selectinload(Document.tag_items),
                selectinload(Library.documents).selectinload(Document.annotations),
            )
        )
    ).scalar_one_or_none()
    if lib is None or lib.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Library not found")
    # 级联删除前先清理各文档的磁盘文件（含解析产物）
    for doc in lib.documents:
        _unlink_doc_files(doc)
    await db.delete(lib)
    await db.commit()
