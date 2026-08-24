"""异步数据库：SQLAlchemy 2.0 async，SQLite(默认) / PostgreSQL 双支持。

SQLite 开启 WAL、foreign_keys、busy_timeout，支持进程内并发读写。
"""
from __future__ import annotations

import json
import re
from collections.abc import AsyncGenerator

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from .config import get_settings


class Base(DeclarativeBase):
    pass


def _make_engine():
    settings = get_settings()
    settings.ensure_dirs()
    url = settings.database_url
    kwargs = {"echo": False}
    if url.startswith("sqlite"):
        kwargs["connect_args"] = {"timeout": 20}
    engine = create_async_engine(url, **kwargs)

    if url.startswith("sqlite"):

        @event.listens_for(engine.sync_engine, "connect")
        def _sqlite_pragmas(dbapi_conn, _):  # pragma: no cover
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA foreign_keys=ON")
            cur.execute("PRAGMA busy_timeout=5000")
            cur.close()

    return engine


engine = _make_engine()
SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


_MIGRATIONS: list[tuple[str, str, str]] = [
    # (表, 列, 类型) —— 幂等 ADD COLUMN（create_all 不会给已有表加列）
    # 注意：documents.direction/dataset/authors/tags 已迁移为独立条目表，勿再补列
    ("chunks", "section", "VARCHAR(255)"),  # 所属（段落标题等）
    ("chunks", "remark", "TEXT"),          # 备注
    ("chunks", "parent_id", "INTEGER"),    # 母块 id（二次分块母子关系）
    ("libraries", "description", "TEXT"),  # 知识库描述
    ("drafts", "system_prompt", "TEXT"),   # 稿件绑定的系统提示词（空=用默认）
    ("drafts", "sections", "TEXT"),        # 结构化大纲：[{id,level,title,notes,result}]
    ("drafts", "doc_title", "VARCHAR(512)"),  # 文档正式标题（论文题目，与稿件名分离）
]


async def _run_light_migrations(conn) -> None:
    """SQLite/PostgreSQL 通用轻量迁移：为缺失的列补 ALTER TABLE。"""
    for table, column, col_type in _MIGRATIONS:
        exists = False
        if engine.url.drivername.startswith("sqlite"):
            rows = (await conn.execute(text(f'PRAGMA table_info("{table}")'))).fetchall()
            exists = any(r[1] == column for r in rows)
        else:
            rows = await conn.execute(
                text(
                    "SELECT 1 FROM information_schema.columns "
                    "WHERE table_name = :t AND column_name = :c"
                ),
                {"t": table, "c": column},
            )
            exists = rows.first() is not None
        if not exists:
            await conn.execute(text(f'ALTER TABLE "{table}" ADD COLUMN "{column}" {col_type}'))


_MULTI_SPLIT_RE = re.compile(r"[,;，；、]")


def _split_multi(value: str | None) -> list[str]:
    """把逗号/分号/顿号分隔的字符串拆成条目（旧版单字符串存储的兼容解析）。"""
    if not value:
        return []
    return [s.strip() for s in _MULTI_SPLIT_RE.split(value) if s and s.strip()]


def _json_names(value: str | None) -> list[str]:
    """解析旧版 authors/tags JSON 列，提取名称列表。"""
    if not value:
        return []
    try:
        data = json.loads(value)
    except (TypeError, ValueError):
        return []
    names = []
    for item in data or []:
        if isinstance(item, str):
            names.append(item.strip())
        elif isinstance(item, dict) and item.get("name"):
            names.append(str(item["name"]).strip())
    return [n for n in names if n]


async def _existing_columns(conn, table: str) -> set[str]:
    """返回表中已存在的列名集合（SQLite / PostgreSQL 通用）。"""
    if engine.url.drivername.startswith("sqlite"):
        rows = (await conn.execute(text(f'PRAGMA table_info("{table}")'))).fetchall()
        return {r[1] for r in rows}
    rows = await conn.execute(
        text("SELECT column_name FROM information_schema.columns WHERE table_name = :t"),
        {"t": table},
    )
    return {r[0] for r in rows}


async def _migrate_document_meta(conn) -> None:
    """把旧版 documents.direction/dataset/authors/tags 列迁移为独立条目表。

    旧列存在时执行：拆分字符串/JSON 写入 directions/datasets/authors/tags
    字典表及 document_* 关联表，随后删除旧列。一次性迁移，之后启动自动跳过。
    """
    legacy = await _existing_columns(conn, "documents")
    target = {"direction", "dataset", "authors", "tags"} & legacy
    if not target:
        return

    rows = (
        await conn.execute(
            text(
                "SELECT id, user_id, direction, dataset, authors, tags FROM documents"
            )
        )
    ).fetchall()
    for doc_id, user_id, direction, dataset, authors, tags in rows:
        for dict_table, names in (
            ("directions", _split_multi(direction)),
            ("datasets", _split_multi(dataset)),
            ("authors", _json_names(authors)),
            ("tags", _json_names(tags)),
        ):
            id_col = f"{dict_table[:-1]}_id"
            for name in names:
                await conn.execute(
                    text(
                        f"INSERT INTO {dict_table} (user_id, name) "
                        "SELECT :uid, :name "
                        f"WHERE NOT EXISTS (SELECT 1 FROM {dict_table} "
                        "WHERE user_id = :uid AND name = :name)"
                    ),
                    {"uid": user_id, "name": name},
                )
                row = (
                    await conn.execute(
                        text(f"SELECT id FROM {dict_table} WHERE user_id = :uid AND name = :name"),
                        {"uid": user_id, "name": name},
                    )
                ).first()
                if row is None:
                    continue
                await conn.execute(
                    text(
                        f"INSERT INTO document_{dict_table} (document_id, {id_col}) "
                        "VALUES (:did, :id) ON CONFLICT DO NOTHING"
                    ),
                    {"did": doc_id, "id": row[0]},
                )

    # 删除旧列（SQLite ≥ 3.35 / PostgreSQL 均支持；失败则保留，无害且不再读写）
    for col in sorted(target):
        try:
            await conn.execute(text(f'ALTER TABLE "documents" DROP COLUMN "{col}"'))
        except Exception:
            pass


async def _migrate_chunk_status(conn) -> None:
    """分块状态升级：旧值 ready / to_store → to_embed（内容已就绪 ≈ 待嵌入）。

    幂等：只更新仍为旧值的行，重复执行无副作用。
    """
    await conn.execute(
        text("UPDATE chunks SET status = 'to_embed' WHERE status = 'ready'")
    )
    await conn.execute(
        text("UPDATE chunks SET status = 'to_embed' WHERE status = 'to_store'")
    )


async def init_db() -> None:
    """建表（开发用 create_all + 轻量列迁移；生产可切 Alembic 迁移）。"""
    from zot_api.db import models  # noqa: F401  确保模型注册

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await _run_light_migrations(conn)
        await _migrate_document_meta(conn)
        await _migrate_chunk_status(conn)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with SessionLocal() as session:
        yield session
