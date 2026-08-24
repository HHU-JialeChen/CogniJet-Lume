"""设置路由：AI 能力状态 / API key 管理（运行期热更新）。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ...core.config import get_settings
from ...core.db import get_db
from ...core.settings_store import _KEY_MAP, key_sources, list_keys, set_key
from ...db.models import User
from ...schemas import AIStatusOut, SettingOut, SettingUpdate
from ..deps import get_current_user

router = APIRouter(prefix="/settings", tags=["settings"])


def _mask_key(value: str) -> str:
    """掩码：保留后 4 位，其余打星（如 ****abcd），不泄露明文。"""
    v = (value or "").strip()
    if not v:
        return ""
    if len(v) <= 4:
        return "*" * len(v)
    return "*" * (len(v) - 4) + v[-4:]


@router.get("/status", response_model=SettingOut)
async def get_status(
    db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    s = get_settings()
    keys = await list_keys(db)
    sources = await key_sources(db)
    # 当前生效值（settings 单例已被 DB 覆盖，即最终生效的明文）→ 掩码
    # 统一由 _KEY_MAP 单一注册表遍历生成，三个 key 的掩码/来源逻辑完全一致
    attr_map = {k: getattr(s, attr) for k, attr in _KEY_MAP.items()}
    return SettingOut(
        llm=AIStatusOut(
            llm_enabled=s.llm_enabled,
            llm_model=s.llm_model if s.llm_enabled else None,
            embedding_enabled=s.embedding_enabled,
            embedding_model=s.embedding_model if s.embedding_enabled else None,
            embedding_dimensions=s.embedding_dimensions if s.embedding_enabled else None,
            mineru_enabled=s.mineru_enabled,
            mineru_model_version=s.mineru_model_version if s.mineru_enabled else None,
            rerank_enabled=s.rerank_enabled,
            rerank_model=s.rerank_model if s.rerank_enabled else None,
        ),
        configured_keys=[k for k, v in keys.items() if v],
        key_masks={k: _mask_key(v) for k, v in attr_map.items() if v},
        key_sources={k: src for k, src in sources.items() if src},
    )


@router.put("/keys/{key}")
async def update_key(
    key: str,
    req: SettingUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if not user.is_admin:
        raise HTTPException(403, "Admin only")
    try:
        await set_key(db, key, req.value or "")
    except KeyError:
        raise HTTPException(404, f"Unknown setting key: {key}")
    return {"ok": True, "key": key, "configured": bool(req.value)}


@router.delete("/keys/{key}")
async def delete_key(
    key: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if not user.is_admin:
        raise HTTPException(403, "Admin only")
    await set_key(db, key, "")
    return {"ok": True, "key": key, "configured": False}
