"""后台任务：进程内 asyncio 队列 + 任务注册。"""
from __future__ import annotations

from ..core.config import get_settings
from .inproc import InProcessAsyncQueue, RetryableError
from .tasks import register_all

_queue: InProcessAsyncQueue | None = None


def get_queue() -> InProcessAsyncQueue:
    global _queue
    if _queue is None:
        s = get_settings()
        _queue = InProcessAsyncQueue(
            concurrency=s.job_concurrency, max_attempts=s.job_max_attempts
        )
        register_all(_queue)
    return _queue


async def enqueue(db, job_type: str, payload: dict):
    """供 API 层调用：立即入队（不等待 worker 消费）。"""
    q = get_queue()
    return await q.enqueue(job_type, payload)


async def start_queue() -> None:
    await get_queue().start()


async def stop_queue() -> None:
    if _queue is not None:
        await _queue.stop()
