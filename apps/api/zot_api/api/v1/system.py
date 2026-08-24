"""系统路由：健康检查（公开）。"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from sqlalchemy import text

from ...core.config import get_settings
from ...core.db import SessionLocal
from ...db.models import KnowledgeBase  # noqa: F401  确保模型注册

router = APIRouter(prefix="/system", tags=["system"])


@router.get("/health")
async def health():
    s = get_settings()
    return {
        "status": "ok",
        "app": s.app_name,
        "ai": {
            "llm": s.llm_enabled,
            "embedding": s.embedding_enabled,
            "mineru": s.mineru_enabled,
        },
    }


@router.get("/ready")
async def ready():
    """桌面壳启动探针：应用可服务（数据库可连接）即返回 200。"""
    try:
        async with SessionLocal() as session:
            await session.execute(text("SELECT 1"))
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=503, detail="database not ready") from exc
    return {"status": "ready"}
