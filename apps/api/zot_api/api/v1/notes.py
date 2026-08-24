"""笔记路由：可挂载到 文献 / 标注 / 分片（document|annotation|chunk）。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...core.db import get_db
from ...db.models import Annotation, Document, Note, User
from ...schemas import NoteCreate, NoteOut, NoteUpdate
from ..deps import get_current_user

router = APIRouter(prefix="/documents", tags=["notes"])
note_router = APIRouter(prefix="/notes", tags=["notes"])


async def _get_owned_document(doc_id: int, user: User, db: AsyncSession) -> Document:
    doc = await db.get(Document, doc_id)
    if doc is None or doc.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")
    return doc


async def _get_owned_note(note_id: int, user: User, db: AsyncSession) -> Note:
    note = await db.get(Note, note_id)
    if note is None or note.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Note not found")
    return note


async def _validate_target(doc: Document, target_type: str, target_id: int | None, db: AsyncSession) -> None:
    """挂载目标必须属于同一文档（annotation/chunk 时校验 id 存在）。"""
    if target_type == "annotation":
        ann = await db.get(Annotation, target_id or 0)
        if ann is None or ann.document_id != doc.id:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Target annotation not in document")
    elif target_type == "chunk":
        from ...db.models import Chunk

        chunk = await db.get(Chunk, target_id or 0)
        if chunk is None or chunk.document_id != doc.id:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Target chunk not in document")


@router.get("/{doc_id}/notes", response_model=list[NoteOut])
async def list_notes(
    doc_id: int,
    target_type: str | None = None,
    target_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    await _get_owned_document(doc_id, user, db)
    conds = [Note.document_id == doc_id, Note.user_id == user.id]
    if target_type:
        conds.append(Note.target_type == target_type)
    if target_id is not None:
        conds.append(Note.target_id == target_id)
    rows = (
        await db.execute(
            select(Note).where(*conds).order_by(Note.created_at.desc())
        )
    ).scalars().all()
    return [NoteOut.model_validate(n) for n in rows]


@router.post("/{doc_id}/notes", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
async def create_note(
    doc_id: int,
    req: NoteCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    doc = await _get_owned_document(doc_id, user, db)
    if req.target_type == "document":
        req.target_id = None
    await _validate_target(doc, req.target_type, req.target_id, db)
    note = Note(
        document_id=doc.id,
        user_id=user.id,
        target_type=req.target_type,
        target_id=req.target_id,
        content=req.content,
    )
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return NoteOut.model_validate(note)


@note_router.patch("/{note_id}", response_model=NoteOut)
async def update_note(
    note_id: int,
    req: NoteUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    note = await _get_owned_note(note_id, user, db)
    data = req.model_dump(exclude_unset=True)
    for k, v in data.items():
        setattr(note, k, v)
    await db.commit()
    await db.refresh(note)
    return NoteOut.model_validate(note)


@note_router.delete("/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_note(
    note_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    note = await _get_owned_note(note_id, user, db)
    await db.delete(note)
    await db.commit()
