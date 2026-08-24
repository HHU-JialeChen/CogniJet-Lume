"""Embedding 封装。

- 阿里云百炼 text-embedding-v3/v4 区分两套向量空间（不可混用）：
    - text_type="query"：用户查询（为"提问/查找"优化）；
    - text_type="document"：文档 chunk 入库（为"被匹配"优化）。
  该参数仅 DashScope 原生接口支持（OpenAI 兼容模式不支持），
  因此传入 text_type 时走原生接口，未传入时回退 OpenAI 兼容模式（兼容 Gemini 等）。
- 单次请求批量上限取各服务最小值：Gemini 限制 ≤10 条，阿里 v3 限制 ≤25 条，
  统一按 10 条分批，避免 400 InvalidParameter 报错。
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass

import httpx
from openai import AsyncOpenAI

from .config import get_settings

# 单次请求批量上限（Gemini OpenAI 兼容端点限制 ≤10，阿里 text-embedding-v3 ≤25，取小值）
API_BATCH_LIMIT = 10
# 默认批量大小
BATCH_SIZE = API_BATCH_LIMIT
# 单批失败重试次数
MAX_RETRIES = 2
# DashScope 原生 embedding 端点（text_type 仅原生接口支持）
DASHSCOPE_NATIVE_URL = (
    "https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding"
)


@dataclass
class EmbeddingConfig:
    api_key: str
    base_url: str
    model: str
    dimensions: int
    native_url: str = DASHSCOPE_NATIVE_URL


def get_embedding_config() -> EmbeddingConfig | None:
    """返回当前生效的嵌入配置；未配置 key 时返回 None。"""
    s = get_settings()
    if not s.embedding_enabled:
        return None
    return EmbeddingConfig(
        api_key=s.embedding_api_key,
        base_url=s.embedding_base_url,
        model=s.embedding_model,
        dimensions=s.embedding_dimensions,
        native_url=s.embedding_native_url or DASHSCOPE_NATIVE_URL,
    )


async def _embed_dashscope_native(
    texts: list[str], config: EmbeddingConfig, text_type: str, batch_size: int
) -> list[list[float]]:
    """DashScope 原生接口嵌入：query / document 两套向量空间分离。

    请求体（text-embedding-v3）：{"model", "input": {"texts": [...]},
    "parameters": {"text_type", "dimensions"}}
    响应：output.embeddings[]，按 text_index 恢复输入顺序。
    """
    vectors: list[list[float]] = []
    async with httpx.AsyncClient(timeout=60) as client:
        for i in range(0, len(texts), batch_size):
            batch = texts[i : i + batch_size]
            payload = {
                "model": config.model,
                "input": {"texts": batch},
                "parameters": {
                    "text_type": text_type,
                    # 注意：DashScope 原生接口用单数 dimension（OpenAI 兼容风格才是 dimensions）
                    "dimension": config.dimensions,
                },
            }
            last_err: Exception | None = None
            for attempt in range(MAX_RETRIES):
                try:
                    resp = await client.post(
                        config.native_url,
                        headers={"Authorization": f"Bearer {config.api_key}"},
                        json=payload,
                    )
                    if resp.status_code != 200:
                        raise RuntimeError(
                            f"DashScope embedding HTTP {resp.status_code}: {resp.text[:200]}"
                        )
                    data = resp.json()
                    items = sorted(
                        data["output"]["embeddings"], key=lambda e: e["text_index"]
                    )
                    vectors.extend(item["embedding"] for item in items)
                    break
                except Exception as e:  # noqa: BLE001 - 网络/限流等外部错误统一重试
                    last_err = e
                    if attempt < MAX_RETRIES - 1:
                        await asyncio.sleep(1.5 * (attempt + 1))
            else:
                raise RuntimeError(
                    f"嵌入第 {i // batch_size + 1} 批失败: {last_err}"
                ) from last_err
    return vectors


async def embed_texts(
    texts: list[str],
    config: EmbeddingConfig | None = None,
    batch_size: int = BATCH_SIZE,
    text_type: str | None = None,
) -> list[list[float]]:
    """批量嵌入文本，返回与输入顺序一致的向量列表。

    - text_type="query" / "document"：走 DashScope 原生接口，
      保证查询向量与文档向量落在各自的向量空间（两者不可混用）；
    - text_type=None：走 OpenAI 兼容模式（原逻辑，兼容 Gemini 等端点）。
    - 单批失败自动重试（最多 MAX_RETRIES 次）；全部失败时抛出最后一次异常。
    """
    if config is None:
        config = get_embedding_config()
    if config is None:
        raise RuntimeError("未配置嵌入 API Key（EMBEDDING_API_KEY）")

    if text_type in ("query", "document"):
        return await _embed_dashscope_native(texts, config, text_type, batch_size)

    client = AsyncOpenAI(api_key=config.api_key, base_url=config.base_url)
    vectors: list[list[float]] = []

    for i in range(0, len(texts), batch_size):
        batch = texts[i : i + batch_size]
        last_err: Exception | None = None
        for attempt in range(MAX_RETRIES):
            try:
                resp = await client.embeddings.create(
                    model=config.model,
                    input=batch,
                    dimensions=config.dimensions,
                )
                ordered = [item.embedding for item in sorted(resp.data, key=lambda d: d.index)]
                vectors.extend(ordered)
                break
            except Exception as e:  # noqa: BLE001 - 网络/限流等外部错误统一重试
                last_err = e
                if attempt < MAX_RETRIES - 1:
                    await asyncio.sleep(1.5 * (attempt + 1))
        else:
            raise RuntimeError(f"嵌入第 {i // batch_size + 1} 批失败: {last_err}") from last_err

    return vectors
