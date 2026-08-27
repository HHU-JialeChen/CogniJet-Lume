"""Agent 工作流 REST API：CRUD + 校验 + SSE 流式运行。"""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..api.deps import get_current_user
from ..core.db import get_db
from ..db.models import Flow, User
from .compiler import validate_definition
from .runtime import run_flow_events
from .schemas import FlowDefinition, FlowRunRequest

router = APIRouter(prefix="/flows", tags=["flows"])

SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


def _serialize(flow: Flow) -> dict:
    try:
        graph = json.loads(flow.graph_json)
    except json.JSONDecodeError:
        graph = {}
    return {
        "id": flow.id,
        "name": flow.name,
        "description": flow.description,
        "graph": graph,
        "created_at": flow.created_at.isoformat(),
        "updated_at": flow.updated_at.isoformat(),
    }


def _dump_graph(defn: FlowDefinition) -> str:
    return json.dumps(
        {
            "nodes": [n.model_dump() for n in defn.nodes],
            "edges": [e.model_dump() for e in defn.edges],
        },
        ensure_ascii=False,
    )


async def _get_owned(flow_id: int, user: User, db: AsyncSession) -> Flow:
    flow = (
        await db.execute(
            select(Flow).where(Flow.id == flow_id, Flow.user_id == user.id)
        )
    ).scalar_one_or_none()
    if flow is None:
        raise HTTPException(404, "工作流不存在")
    return flow


@router.get("")
async def list_flows(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    rows = (
        (
            await db.execute(
                select(Flow)
                .where(Flow.user_id == user.id)
                .order_by(Flow.updated_at.desc())
            )
        )
        .scalars()
        .all()
    )
    return [_serialize(f) for f in rows]


@router.post("", status_code=201)
async def create_flow(
    defn: FlowDefinition,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    flow = Flow(
        user_id=user.id,
        name=defn.name,
        description=defn.description,
        graph_json=_dump_graph(defn),
    )
    db.add(flow)
    await db.commit()
    await db.refresh(flow)
    return _serialize(flow)


@router.get("/{flow_id}")
async def get_flow(
    flow_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    return _serialize(await _get_owned(flow_id, user, db))


@router.put("/{flow_id}")
async def update_flow(
    flow_id: int,
    defn: FlowDefinition,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    flow = await _get_owned(flow_id, user, db)
    flow.name = defn.name
    flow.description = defn.description
    flow.graph_json = _dump_graph(defn)
    await db.commit()
    await db.refresh(flow)
    return _serialize(flow)


@router.delete("/{flow_id}", status_code=204)
async def delete_flow(
    flow_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    flow = await _get_owned(flow_id, user, db)
    await db.delete(flow)
    await db.commit()


@router.post("/{flow_id}/validate")
async def validate_flow(
    flow_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    flow = await _get_owned(flow_id, user, db)
    try:
        defn = FlowDefinition.model_validate(json.loads(flow.graph_json))
    except Exception as e:  # noqa: BLE001
        return {"valid": False, "errors": [f"工作流定义解析失败：{e}"]}
    errors = validate_definition(defn)
    return {"valid": not errors, "errors": errors}


@router.post("/{flow_id}/run")
async def run_flow(
    flow_id: int,
    req: FlowRunRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    flow = await _get_owned(flow_id, user, db)
    try:
        defn = FlowDefinition.model_validate(json.loads(flow.graph_json))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"工作流定义解析失败：{e}")

    async def gen():
        async for ev in run_flow_events(defn, req.inputs or {}):
            yield _sse(ev)

    return StreamingResponse(
        gen(), media_type="text/event-stream", headers=SSE_HEADERS
    )
