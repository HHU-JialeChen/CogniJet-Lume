"""后台任务实现。

PROCESS_DOCUMENT: 上传 → MinerU 解析（断点续传）→ Markdown 落盘 → 更新文档状态
后续阶段扩展: EMBED_CHUNKS / BUILD_KB / EXTRACT_METADATA
"""
from __future__ import annotations

import logging
from pathlib import Path

from httpx import HTTPError
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.db import SessionLocal
from ..db.models import Document
from ..parsing.mineru import MinerUError
from ..parsing.service import ParseError, ParsingService
from .inproc import RetryableError, SaveCheckpoint

logger = logging.getLogger(__name__)

# MinerU 限流/额度类错误码 → 可重试
_RETRYABLE_ERR_CODES = ("A0202", "A0211", "-60008", "-60018")


async def _save_document_parse_state(doc_id: int, **fields) -> None:
    async with SessionLocal() as db:
        await db.execute(update(Document).where(Document.id == doc_id).values(**fields))
        await db.commit()


async def process_document(job, save_checkpoint: SaveCheckpoint) -> None:
    """解析文档任务：checkpoint 存 mineru batch_id，崩溃/重启后从断点续传。"""
    settings = get_settings()
    doc_id = job.payload["document_id"]

    async with SessionLocal() as db:
        doc = await db.get(Document, doc_id)
        if doc is None:
            return  # 文档已删除
        storage_path = doc.storage_path
        await db.execute(
            update(Document)
            .where(Document.id == doc_id)
            .values(parse_status="parsing", parse_error=None)
        )
        await db.commit()

    try:
        service = ParsingService(settings)
        result = await service.parse(storage_path, job.checkpoint, save_checkpoint)
    except RetryableError as e:
        # 重试次数已耗尽（job.attempts 本轮已 +1）：回退文档状态，避免一直卡 parsing
        if job.attempts >= job.max_attempts:
            await _save_document_parse_state(
                doc_id, parse_status="failed", parse_error=f"解析重试次数用尽: {e}"[:2000]
            )
        raise
    except HTTPError as e:
        # 网络瞬时故障兜底（连接/读超时、连接重置等，MinerU 层已尽力重试）：
        # 不置 failed，转可重试；checkpoint 已含 batch_id，重试时直接续传轮询已完成任务
        raise RetryableError(f"MinerU network error: {e}") from e
    except MinerUError as e:
        msg = str(e)
        if any(code in msg for code in _RETRYABLE_ERR_CODES):
            raise RetryableError(msg)
        await _save_document_parse_state(doc_id, parse_status="failed", parse_error=msg[:2000])
        raise
    except ParseError as e:
        await _save_document_parse_state(
            doc_id, parse_status="failed", parse_error=str(e)[:2000]
        )
        raise
    except Exception as e:
        # 未知异常兜底：回退 failed，避免一直停留在 parsing
        msg = str(e)
        await _save_document_parse_state(
            doc_id, parse_status="failed", parse_error=msg[:2000]
        )
        raise

    # 解析产物与原 PDF 同目录对应存放（带内容签名，同文件重复解析自动命中缓存）
    await _save_document_parse_state(
        doc_id,
        parse_status="done",
        parsed_md_path=result.cache_path,
        parse_progress=100.0,
    )
    logger.info("document %d parsed (%s), %d chars", doc_id, result.parser, len(result.markdown))


def register_all(queue) -> None:
    queue.register("PROCESS_DOCUMENT", process_document)
