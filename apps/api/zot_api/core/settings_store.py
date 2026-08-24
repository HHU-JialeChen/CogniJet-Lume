"""运行期设置：API key 加密入库，启动时覆盖 settings 单例。

优先级: 数据库 Setting > .env / 环境变量
支持热更新：保存后调用 reload() 立即生效（影响后续新建任务）。
"""
from __future__ import annotations

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db.models import Setting
from .config import get_settings
from .crypto import decrypt_secret, encrypt_secret

# Setting.key → settings 属性名 映射
# 注：Rerank 不再单独配置 Key，始终复用 EMBEDDING_API_KEY（阿里云百炼同一 Key）
_KEY_MAP = {
    "LLM_API_KEY": "llm_api_key",
    "EMBEDDING_API_KEY": "embedding_api_key",
    "MINERU_API_KEY": "mineru_api_key",
}
_SENSITIVE = True  # 存储时加密


async def list_keys(db: AsyncSession) -> dict[str, bool]:
    """返回已配置 key 清单（不含明文）。

    合并两个来源：数据库 Setting（运行期保存）+ .env / 环境变量（config 单例）。
    优先级为数据库 > .env：数据库有值时 settings 单例已被 reload 覆盖为其值，
    故 db or env 在两种情况下都能正确反映"当前生效配置"。
    统一由 _KEY_MAP 单一注册表遍历生成，三个 key 的读路径完全一致。
    """
    rows = (await db.execute(select(Setting))).scalars().all()
    db_keys = {s.key: bool(s.value) for s in rows if s.key in _KEY_MAP}
    s = get_settings()
    return {
        k: bool(db_keys.get(k) or getattr(s, attr))
        for k, attr in _KEY_MAP.items()
    }


async def key_sources(db: AsyncSession) -> dict[str, str]:
    """返回每个 key 的生效来源："db"（运行期保存）/ "env"（.env 或环境变量）/ ""（未配置）。

    与 list_keys 同一优先级规则（数据库 > .env），供前端展示来源标识。
    """
    rows = (await db.execute(select(Setting))).scalars().all()
    db_keys = {s.key for s in rows if s.key in _KEY_MAP and s.value}
    s = get_settings()
    return {
        k: ("db" if k in db_keys else ("env" if getattr(s, attr) else ""))
        for k, attr in _KEY_MAP.items()
    }


async def set_key(db: AsyncSession, key: str, value: str) -> None:
    if key not in _KEY_MAP:
        raise KeyError(f"Unknown setting key: {key}")
    if not value:
        await db.execute(delete(Setting).where(Setting.key == key))
    else:
        enc = encrypt_secret(value) if _SENSITIVE else value
        row = (await db.execute(select(Setting).where(Setting.key == key))).scalar_one_or_none()
        if row is None:
            db.add(Setting(key=key, value=enc))
        else:
            row.value = enc
    await db.commit()
    await reload(db)


async def reload(db: AsyncSession) -> None:
    """从 DB 读取 key 覆盖 settings 单例（仅覆盖显式配置的项）。"""
    settings = get_settings()
    rows = (await db.execute(select(Setting).where(Setting.key.in_(_KEY_MAP.keys())))).scalars().all()
    for row in rows:
        attr = _KEY_MAP[row.key]
        if row.value:
            plain = decrypt_secret(row.value) if _SENSITIVE else row.value
            setattr(settings, attr, plain)
