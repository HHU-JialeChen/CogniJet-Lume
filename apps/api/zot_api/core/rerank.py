"""Rerank 封装（阿里云百炼 compatible-mode /v1/rerank，模型 qwen3-rerank）。

在双塔向量检索（bi-encoder，粗排）之后做二阶段精排：
- query 与每个候选文档做深度交互，相关性分数更准；
- 未配置 Rerank Key 时自动回退复用 Embedding 的百炼 Key；
- 任何失败返回 None，由调用方降级为纯向量检索排序。
"""
from __future__ import annotations

import logging

import httpx

from .config import get_settings

logger = logging.getLogger(__name__)

# 单次重排序最多候选文档数（qwen3-rerank 限制，取保守值）
MAX_DOCUMENTS = 30
# 查询文本最大长度（截断，避免超限）
MAX_QUERY_CHARS = 500
# 请求超时（秒）
TIMEOUT_SECONDS = 30


def get_rerank_config() -> dict | None:
    """返回当前生效的重排序配置；不可用（无 Key）时返回 None。

    Rerank 始终复用 Embedding 的百炼 Key（EMBEDDING_API_KEY）。
    """
    s = get_settings()
    key = s.embedding_api_key
    if not key:
        return None
    return {
        "base_url": s.rerank_base_url,
        "api_key": key,
        "model": s.rerank_model,
    }


async def rerank_documents(
    query: str,
    documents: list[str],
) -> list[float] | None:
    """按 query 对 documents 重排序。

    返回与 documents 等长、一一对应的相关性分数列表（0~1，越大越相关）；
    调用失败或结果不完整时返回 None（调用方降级为原排序）。
    """
    cfg = get_rerank_config()
    if cfg is None or not documents:
        return None

    docs = documents[:MAX_DOCUMENTS]
    # qwen3-rerank 走 Compatible API 兼容端点（复数路径 /v1/reranks，OpenAI 风格响应）
    url = cfg["base_url"].rstrip("/") + "/reranks"
    payload = {
        "model": cfg["model"],
        "query": query[:MAX_QUERY_CHARS],
        "documents": docs,
        "top_n": len(docs),
        "return_documents": False,
    }
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            resp = await client.post(
                url,
                headers={
                    "Authorization": f"Bearer {cfg['api_key']}",
                    "Content-Type": "application/json",
                },
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:  # noqa: BLE001 - 网络/限流/HTTP 错误统一降级
        logger.warning("rerank request failed: %s", exc)
        return None

    results = data.get("results") or []
    scores: list[float | None] = [None] * len(docs)
    for r in results:
        idx = r.get("index")
        if isinstance(idx, int) and 0 <= idx < len(docs):
            scores[idx] = float(r.get("relevance_score", 0.0))
    if any(v is None for v in scores):
        logger.warning("rerank response incomplete: %s", data)
        return None
    return scores  # type: ignore[return-value]
