"""文档解析编排：MinerU 官方 API（主）→ MarkItDown 本地（无 key 回退）。

所有格式统一转换为 Markdown 后交给下游（分片/嵌入）。
解析缓存旁落：{storage_path}.parsed.{sig}.md，重复解析直接命中。
"""
from __future__ import annotations

import hashlib
from collections.abc import Awaitable, Callable
from pathlib import Path

from ..core.config import Settings
from .mineru import MinerUClient

MINERU_SIGNATURE_ATTR = "_mineru_batch_id"

SaveCheckpoint = Callable[[dict], Awaitable[None]]


class ParseError(Exception):
    pass


class ParseResult:
    def __init__(self, markdown: str, parser: str, cache_path: str = ""):
        self.markdown = markdown
        self.parser = parser  # mineru | markitdown | cache
        self.cache_path = cache_path  # 解析产物落盘路径（与原 PDF 同目录）


class ParsingService:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.mineru = MinerUClient(settings)

    # ---------- 解析（任务内调用，checkpoint 由任务层回调持久化）----------
    async def parse(
        self, storage_path: str, checkpoint: dict, save_checkpoint: SaveCheckpoint | None = None
    ) -> ParseResult:
        """解析文件 → markdown。checkpoint 保存 mineru batch_id 实现断点续传。"""
        path = Path(storage_path)
        if not path.exists():
            raise ParseError(f"File missing: {storage_path}")

        sig = hashlib.md5(path.read_bytes()).hexdigest()[:12]
        cache = path.with_name(f"{path.name}.parsed.{sig}.md")
        if cache.exists():
            return ParseResult(
                cache.read_text(encoding="utf-8"), "cache", str(cache)
            )

        if self.mineru.enabled():
            result = await self._parse_with_mineru(path, checkpoint, save_checkpoint)
        else:
            result = self._parse_with_markitdown(path)
        cache.write_text(result.markdown, encoding="utf-8")
        result.cache_path = str(cache)
        return result

    # ---------- MinerU 主路径（异步任务 + 断点续传）----------
    async def _parse_with_mineru(
        self, path: Path, checkpoint: dict, save_checkpoint: SaveCheckpoint | None
    ) -> ParseResult:
        batch_id = checkpoint.get(MINERU_SIGNATURE_ATTR)
        if not batch_id:
            created = await self.mineru.create_batch(path.name)
            batch_id = created["batch_id"]
            upload_url = created["upload_url"]
            await self.mineru.upload_file(upload_url, str(path))
            checkpoint[MINERU_SIGNATURE_ATTR] = batch_id  # 立即持久化，断点可续
            if save_checkpoint is not None:
                await save_checkpoint(checkpoint)
        item = await self.mineru.wait_until_done(batch_id)
        md = await self.mineru.download_full_md(item)
        return ParseResult(md, "mineru")

    # ---------- 本地回退（无 MinerU key）----------
    def _parse_with_markitdown(self, path: Path) -> ParseResult:
        try:
            from markitdown import MarkItDown
        except ImportError:
            raise ParseError(
                "No MINERU_API_KEY configured and markitdown is not installed. "
                "Install with: pip install 'markitdown[all]' or configure MinerU."
            )
        md = MarkItDown()
        result = md.convert(str(path))
        return ParseResult(result.text_content or "", "markitdown")


def get_parsing_service() -> ParsingService:
    from ..core.config import get_settings
    return ParsingService(get_settings())
