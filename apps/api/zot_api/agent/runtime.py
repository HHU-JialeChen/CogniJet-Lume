"""工作流运行时：编译 → 执行 → SSE 事件流。

事件协议（data 行 JSON）：
- started   {type, thread_id}
- node_start {type, node}          节点开始执行（debug 流捕获）
- node_done {type, node, output}   节点完成（前端高亮 + 日志）
- delta     {type, text, node}     LLM token 增量
- done      {type, output, tokens, state}
- error     {type, message}
"""
from __future__ import annotations

import logging
import uuid
from typing import Any, AsyncIterator

from .compiler import FlowValidationError, compile_flow, infer_state_fields, validate_definition
from .nodes.llm import extract_text
from .schemas import FlowDefinition

logger = logging.getLogger(__name__)


def _sanitize(value: Any, depth: int = 0) -> Any:
    """裁剪过大输出，避免 SSE 事件体膨胀。"""
    if depth > 3:
        return "..."
    if isinstance(value, dict):
        return {k: _sanitize(v, depth + 1) for k, v in value.items()}
    if isinstance(value, list):
        return [_sanitize(v, depth + 1) for v in value[:20]]
    if isinstance(value, str) and len(value) > 2000:
        return value[:2000] + "…"
    return value


async def run_flow_events(
    defn: FlowDefinition, inputs: dict[str, Any]
) -> AsyncIterator[dict[str, Any]]:
    """执行工作流并逐事件产出（SSE 消费）。"""
    errors = validate_definition(defn)
    if errors:
        yield {"type": "error", "message": "；".join(errors)}
        return

    try:
        graph = compile_flow(defn)
    except FlowValidationError as e:
        yield {"type": "error", "message": "；".join(e.errors)}
        return

    # 只保留 State 中声明的输入字段
    state_fields = infer_state_fields(defn)
    clean_inputs = {k: v for k, v in (inputs or {}).items() if k in state_fields}

    thread_id = uuid.uuid4().hex
    config = {"configurable": {"thread_id": thread_id}}
    yield {"type": "started", "thread_id": thread_id}

    tokens = 0
    try:
        async for mode, payload in graph.astream(
            clean_inputs, config=config, stream_mode=["messages", "debug"]
        ):
            if mode == "debug":
                ptype = payload.get("type")
                p = payload.get("payload", {}) or {}
                if ptype == "task":
                    # 节点开始执行
                    yield {"type": "node_start", "node": p.get("name")}
                elif ptype == "task_result":
                    # 节点完成（含占位节点，因为 updates 模式只上报写 state 的节点）
                    yield {
                        "type": "node_done",
                        "node": p.get("name"),
                        "output": _sanitize(p.get("output") or {}),
                    }
            elif mode == "messages":
                # langgraph 1.x: payload 为单个 (chunk, meta)；0.3 为 list[tuple]
                items = [payload] if isinstance(payload, tuple) else payload
                for chunk, meta in items:
                    usage = getattr(chunk, "usage_metadata", None) or {}
                    if usage.get("total_tokens"):
                        tokens = int(usage["total_tokens"])
                    text = extract_text(getattr(chunk, "content", None))
                    if text:
                        yield {
                            "type": "delta",
                            "text": text,
                            "node": (meta or {}).get("langgraph_node"),
                        }

        state = await graph.aget_state(config)
        final: dict[str, Any] = dict(state.values or {})
        output_node = next(n for n in defn.nodes if n.type == "output")
        raw_fields = (
            output_node.config.get("output_fields")
            or output_node.config.get("output_field")
            or []
        )
        if isinstance(raw_fields, str):
            fields = [f.strip() for f in raw_fields.split(",") if f.strip()]
        elif isinstance(raw_fields, list):
            fields = [str(f) for f in raw_fields]
        else:
            fields = []
        out = {f: final.get(f) for f in fields if f in final}
        yield {
            "type": "done",
            "output": _sanitize(out),
            "tokens": tokens,
            "state": _sanitize(final),
        }
    except Exception as e:  # noqa: BLE001
        logger.exception("flow run failed (thread=%s)", thread_id)
        yield {"type": "error", "message": str(e)}
