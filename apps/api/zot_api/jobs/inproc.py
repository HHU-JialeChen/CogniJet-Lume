"""进程内 asyncio 任务队列（参考 SAG jobs/inproc.py 范式，无外部 broker）。

- Job 表持久化状态机: QUEUED → RUNNING → SUCCEEDED/FAILED
- 启动时恢复残留 QUEUED/RUNNING（RUNNING 重置为 QUEUED）
- _claim 原子 UPDATE 抢占，避免重复执行
- 可重试: 瞬时故障（限流/超时/上游不可用）退避重排
"""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.db import SessionLocal
from ..db.models import Job

logger = logging.getLogger(__name__)

Handler = Callable[[Job, dict], Awaitable[None]]
SaveCheckpoint = Callable[[dict], Awaitable[None]]


class RetryableError(Exception):
    """瞬时故障：触发指数退避重排。"""


class InProcessAsyncQueue:
    def __init__(self, concurrency: int = 2, max_attempts: int = 5):
        self._queue: asyncio.Queue[int] = asyncio.Queue()
        self._workers: list[asyncio.Task] = []
        self._concurrency = concurrency
        self._max_attempts = max_attempts
        self._handlers: dict[str, Handler] = {}
        self._running = False

    # ---------- 生命周期 ----------
    async def start(self) -> None:
        self._running = True
        self._workers = [
            asyncio.create_task(self._worker(i), name=f"job-worker-{i}")
            for i in range(self._concurrency)
        ]
        await self._recover()

    async def stop(self) -> None:
        self._running = False
        for w in self._workers:
            w.cancel()
        await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()

    def register(self, job_type: str, handler: Handler) -> None:
        self._handlers[job_type] = handler

    # ---------- 入队 ----------
    async def enqueue(self, job_type: str, payload: dict) -> Job:
        async with SessionLocal() as db:
            job = Job(
                type=job_type,
                payload=payload,
                status="QUEUED",
                max_attempts=self._max_attempts,
            )
            db.add(job)
            await db.commit()
            await db.refresh(job)
        await self._queue.put(job.id)
        return job

    async def _recover(self) -> None:
        """启动恢复：残留 QUEUED/RUNNING 重新入队，未达最大尝试次数的 FAILED 任务也重置为 QUEUED 重试。"""
        async with SessionLocal() as db:
            # 未达最大次数的 FAILED 任务重置为 QUEUED（_claim 只抢占 QUEUED/RUNNING）
            failed_ids = (
                await db.execute(
                    select(Job.id).where(
                        (Job.status == "FAILED") & (Job.attempts < Job.max_attempts)
                    )
                )
            ).scalars().all()
            if failed_ids:
                await db.execute(
                    update(Job)
                    .where(Job.id.in_(failed_ids))
                    .values(status="QUEUED", error=None)
                )
                await db.commit()
            ids = (
                await db.execute(
                    select(Job.id).where(Job.status.in_(["QUEUED", "RUNNING"]))
                )
            ).scalars().all()
        for job_id in ids:
            await self._queue.put(job_id)
        if ids:
            logger.info("Recovered %d leftover jobs", len(ids))

    # ---------- Worker ----------
    async def _worker(self, idx: int) -> None:
        while self._running:
            job_id = await self._queue.get()
            try:
                await self._run_job(job_id)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("worker %d crashed on job %d", idx, job_id)
            finally:
                self._queue.task_done()

    async def _run_job(self, job_id: int) -> None:
        async with SessionLocal() as db:
            # 原子抢占
            claimed = await db.execute(
                update(Job)
                .where(Job.id == job_id, Job.status.in_(["QUEUED", "RUNNING"]))
                .values(status="RUNNING", attempts=Job.attempts + 1, started_at=now())
            )
            if claimed.rowcount == 0:
                return
            job = await db.get(Job, job_id)
            await db.commit()

        handler = self._handlers.get(job.type)
        if handler is None:
            await self._fail(job.id, f"No handler for job type {job.type}")
            return

        # 任务内 checkpoint 持久化回调
        async def save_checkpoint(cp: dict) -> None:
            async with SessionLocal() as db:
                await db.execute(
                    update(Job).where(Job.id == job.id).values(checkpoint=cp)
                )
                await db.commit()

        try:
            await handler(job, save_checkpoint)
            async with SessionLocal() as db:
                await db.execute(
                    update(Job)
                    .where(Job.id == job.id)
                    .values(status="SUCCEEDED", finished_at=now())
                )
                await db.commit()
            logger.info("job %d (%s) succeeded", job.id, job.type)
        except RetryableError as e:
            await self._retry(job, str(e))
        except Exception as e:
            logger.exception("job %d failed", job.id)
            await self._fail(job.id, str(e))

    # ---------- 失败 / 重试 ----------
    async def _retry(self, job: Job, reason: str) -> None:
        if job.attempts >= job.max_attempts:
            await self._fail(job.id, f"Max attempts reached: {reason}")
            return
        delay = 2 ** min(job.attempts, 6)  # 指数退避 2^n 秒
        async with SessionLocal() as db:
            await db.execute(
                update(Job)
                .where(Job.id == job.id)
                .values(status="QUEUED", error=reason, started_at=None)
            )
            await db.commit()
        logger.warning("job %d retry in %ss: %s", job.id, delay, reason)
        await asyncio.sleep(delay)
        await self._queue.put(job.id)

    async def _fail(self, job_id: int, reason: str) -> None:
        async with SessionLocal() as db:
            await db.execute(
                update(Job)
                .where(Job.id == job_id)
                .values(status="FAILED", error=reason[:2000], finished_at=now())
            )
            await db.commit()


def now():
    import datetime as dt
    return dt.datetime.now(dt.timezone.utc)
