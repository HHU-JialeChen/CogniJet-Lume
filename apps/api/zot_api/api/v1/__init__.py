"""API v1 路由聚合。"""
from __future__ import annotations

from fastapi import APIRouter

from ...agent import api as agent_api
from . import (
    auth,
    chat,
    chunks,
    documents,
    explore,
    libraries,
    markups,
    notes,
    settings,
    system,
    transfer,
    vectors,
    write,
)

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(system.router)
api_router.include_router(auth.router)
api_router.include_router(libraries.router)
api_router.include_router(documents.router)
api_router.include_router(transfer.router)
api_router.include_router(markups.router)
api_router.include_router(markups.ann_router)
api_router.include_router(notes.router)
api_router.include_router(notes.note_router)
api_router.include_router(chunks.router)
api_router.include_router(chunks.chunk_router)
api_router.include_router(settings.router)
api_router.include_router(vectors.router)
api_router.include_router(explore.router)
api_router.include_router(chat.router)
api_router.include_router(write.router)
api_router.include_router(agent_api.router)
