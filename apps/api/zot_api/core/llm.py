"""LLM 聊天封装（OpenAI 兼容，默认 DeepSeek），供 AI 问答使用。

与嵌入类似，API key 支持 .env 与运行期设置（settings_store 热更新）；
未配置 key 时返回 None，由调用方提示用户。
"""
from __future__ import annotations

import logging

from openai import AsyncOpenAI

from .config import get_settings

logger = logging.getLogger(__name__)


def get_llm_config() -> dict | None:
    """读取 LLM 配置；未配置 API key 时返回 None。"""
    s = get_settings()
    if not s.llm_api_key:
        return None
    return {
        "base_url": s.llm_base_url,
        "api_key": s.llm_api_key,
        "model": s.llm_model,
        "max_tokens": s.llm_max_tokens,
    }


async def chat_completion(
    messages: list[dict],
    system: str | None = None,
    temperature: float | None = None,
    max_tokens: int | None = None,
    json_mode: bool = False,
) -> str | None:
    """非流式对话补全。任何失败（未配置/网络/超限）返回 None，不抛异常。"""
    cfg = get_llm_config()
    if cfg is None:
        return None
    client = AsyncOpenAI(base_url=cfg["base_url"], api_key=cfg["api_key"])
    try:
        payload = list(messages)
        if system:
            payload = [{"role": "system", "content": system}, *payload]
        kwargs: dict = {"model": cfg["model"], "messages": payload, "temperature": temperature if temperature is not None else 0.3}
        if max_tokens:
            kwargs["max_tokens"] = max_tokens
        else:
            kwargs["max_tokens"] = cfg["max_tokens"]
        if json_mode:
            kwargs["response_format"] = {"type": "json_object"}
        resp = await client.chat.completions.create(**kwargs)
        return resp.choices[0].message.content
    except Exception as exc:  # noqa: BLE001
        logger.warning("LLM chat completion failed: %s", exc)
        return None
    finally:
        await client.close()


async def chat_completion_stream(
    messages: list[dict],
    system: str | None = None,
    temperature: float | None = None,
    max_tokens: int | None = None,
):
    """流式对话补全：逐 token 产出文本增量。

    正常时只产出非空 str；未配置 key / 网络失败 / 超限时产出一次 None 后结束，
    调用方据此判定失败。不会抛异常。
    """
    cfg = get_llm_config()
    if cfg is None:
        yield None
        return
    client = AsyncOpenAI(base_url=cfg["base_url"], api_key=cfg["api_key"])
    try:
        payload = list(messages)
        if system:
            payload = [{"role": "system", "content": system}, *payload]
        kwargs: dict = {
            "model": cfg["model"],
            "messages": payload,
            "temperature": temperature if temperature is not None else 0.3,
            "max_tokens": max_tokens or cfg["max_tokens"],
        }
        stream = await client.chat.completions.create(**kwargs, stream=True)
        async for chunk in stream:
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta.content
            if delta:
                yield delta
    except Exception as exc:  # noqa: BLE001
        logger.warning("LLM chat completion stream failed: %s", exc)
        yield None
    finally:
        await client.close()
