"""标注路由：PDF 页级高亮 / 下划线 / 批注。

坐标约定：rects 存 0-1 页面比例坐标（与渲染 scale 无关），
text 存命中文本（检索用），page_index 提供溯源跳转。

注意：模块名不用 annotations（与 __future__.annotations 冲突）。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ...core.db import get_db
from ...db.models import Annotation, Document, Note, User
from ...schemas import AnnotationCreate, AnnotationOut, AnnotationUpdate
from ..deps import get_current_user

# 列表/创建挂在 /documents/{doc_id}/annotations，改/删挂在 /annotations/{ann_id}
router = APIRouter(prefix="/documents", tags=["annotations"])
ann_router = APIRouter(prefix="/annotations", tags=["annotations"])


async def _get_owned_document(doc_id: int, user: User, db: AsyncSession) -> Document:
    doc = await db.get(Document, doc_id)
    if doc is None or doc.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")
    return doc


async def _get_owned_annotation(ann_id: int, user: User, db: AsyncSession) -> Annotation:
    ann = await db.get(Annotation, ann_id)
    if ann is None or ann.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Annotation not found")
    return ann


@router.get("/{doc_id}/annotations", response_model=list[AnnotationOut])
async def list_annotations(
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    await _get_owned_document(doc_id, user, db)
    rows = (
        await db.execute(
            select(Annotation)
            .where(Annotation.document_id == doc_id, Annotation.user_id == user.id)
            .order_by(Annotation.page_index, Annotation.id)
        )
    ).scalars().all()
    return [AnnotationOut.model_validate(a) for a in rows]


@router.post("/{doc_id}/annotations", response_model=AnnotationOut, status_code=status.HTTP_201_CREATED)
async def create_annotation(
    doc_id: int,
    req: AnnotationCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    doc = await _get_owned_document(doc_id, user, db)
    ann = Annotation(
        document_id=doc.id,
        user_id=user.id,
        kind=req.kind,
        page_index=req.page_index,
        rects=[r.model_dump() for r in req.rects],
        text=req.text,
        note=req.note,
        color=req.color or ("#fef08a" if req.kind == "highlight" else "#fca5a5" if req.kind == "underline" else "#bfdbfe"),
    )
    db.add(ann)
    await db.commit()
    await db.refresh(ann)
    return AnnotationOut.model_validate(ann)


@ann_router.patch("/{ann_id}", response_model=AnnotationOut)
async def update_annotation(
    ann_id: int,
    req: AnnotationUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ann = await _get_owned_annotation(ann_id, user, db)
    data = req.model_dump(exclude_unset=True)
    if "rects" in data and data["rects"] is not None:
        data["rects"] = [r.model_dump() for r in data["rects"]]
    for k, v in data.items():
        setattr(ann, k, v)
    await db.commit()
    await db.refresh(ann)
    return AnnotationOut.model_validate(ann)


@ann_router.delete("/{ann_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_annotation(
    ann_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ann = await _get_owned_annotation(ann_id, user, db)
    # 连带删除挂载在该标注上的笔记
    await db.execute(
        delete(Note).where(Note.target_type == "annotation", Note.target_id == ann.id)
    )
    await db.delete(ann)
    await db.commit()
