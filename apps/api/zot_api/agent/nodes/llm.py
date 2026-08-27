"""LLM 节点：基于 langchain ChatOpenAI（OpenAI 兼容：DeepSeek / 阿里云百炼）。

复用 core.llm.get_llm_config()（运行期设置优先于 .env），
astream 流式调用使 LangGraph 的 stream_mode="messages" 能捕获 token 增量。
"""
from __future__ import annotations

import re
from typing import Any

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI

from ...core.llm import get_llm_config

_TEMPLATE_RE = re.compile(r"\{(\w+)\}")


def render_template(template: str, state: dict[str, Any]) -> str:
    """将 {field_name} 占位符替换为 state 中的值。"""

    def repl(m: re.Match) -> str:
        val = state.get(m.group(1))
        return "" if val is None else str(val)

    return _TEMPLATE_RE.sub(repl, template)


def extract_text(content: Any) -> str:
    """LangChain 消息内容可能为 str 或 content-block 列表。"""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(str(p.get("text", "")) for p in content if isinstance(p, dict))
    return str(content or "")


def make_llm_node(config: dict[str, Any]):
    """构造 LLM 节点函数。返回 {output_field: 文本} 写入 state。"""

    system_prompt = str(config.get("system_prompt") or "")
    template = str(config.get("prompt_template") or "")
    output_field = str(config.get("output_field") or "output")
    model = str(config.get("model") or "")
    temperature = float(config.get("temperature") or 0.3)
    max_tokens = config.get("max_tokens") or None

    async def node(state: dict[str, Any]) -> dict[str, Any]:
        llm_cfg = get_llm_config()
        if llm_cfg is None:
            raise RuntimeError("LLM 未配置：请先在「设置」中填写 LLM API Key")
        prompt = render_template(template, state)
        messages: list[Any] = []
        if system_prompt.strip():
            messages.append(SystemMessage(content=system_prompt))
        messages.append(HumanMessage(content=prompt))
        llm = ChatOpenAI(
            base_url=llm_cfg["base_url"],
            api_key=llm_cfg["api_key"],
            model=model or llm_cfg["model"],
            temperature=temperature,
            max_tokens=int(max_tokens or llm_cfg["max_tokens"]),
            streaming=True,
        )
        chunks: list[str] = []
        async for chunk in llm.astream(messages):
            text = extract_text(chunk.content)
            if text:
                chunks.append(text)
        return {output_field: "".join(chunks)}

    return node
