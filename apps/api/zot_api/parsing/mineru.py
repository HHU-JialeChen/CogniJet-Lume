"""MinerU 官方精准解析 API 适配器。

官方规范（mineru.net/apiManage/docs，已核验）：
- 认证: Authorization: Bearer <token>
- 本地文件: POST /api/v4/file-urls/batch 申请上传链接 → PUT 上传 → 自动提交解析任务
- 轮询:   GET  /api/v4/extract-results/batch/{batch_id}
- 状态:   pending|running|converting|done|failed|waiting-file
- 结果:   done 返回 full_zip_url（内含 full.md + layout.json）

异步任务式：调用方保存 batch_id（checkpoint），可断点续传。
"""
from __future__ import annotations

import asyncio
import io
import zipfile

import aiofiles
import httpx

from ..core.config import Settings

POLL_INTERVAL = 5.0        # 秒
POLL_TIMEOUT = 1800.0      # 30 分钟总超时

# 网络瞬时故障重试次数（连接超时/读超时/5xx/连接重置等，MinerU 平台任务不受影响）
POLL_RETRIES = 4           # 单次轮询重试
DOWNLOAD_RETRIES = 3       # 结果 zip 下载重试
REQUEST_RETRIES = 3        # create_batch / upload 重试

TERMINAL_STATES = {"done", "failed"}


async def _backoff(attempt: int) -> None:
    """指数退避：2^attempt 秒，上限 10s。"""
    await asyncio.sleep(min(2**attempt, 10))


class MinerUError(Exception):
    pass


class MinerUClient:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.base = settings.mineru_base_url.rstrip("/")
        self._headers = {
            "Authorization": f"Bearer {settings.mineru_api_key}",
            "Content-Type": "application/json",
        }

    def enabled(self) -> bool:
        return self.settings.mineru_enabled

    @staticmethod
    def _safe_json(resp: httpx.Response, op: str) -> dict:
        """解析 JSON 响应，非 dict / 解析失败时抛出带上下文的 MinerUError。"""
        try:
            data = resp.json()
        except Exception as e:  # noqa: BLE001 - 统一转 MinerUError
            raise MinerUError(
                f"MinerU {op}: invalid JSON ({resp.status_code}): {resp.text[:200]}"
            ) from e
        if not isinstance(data, dict):
            raise MinerUError(
                f"MinerU {op}: unexpected response type ({resp.status_code}): {resp.text[:200]}"
            )
        return data

    # ---------- 1. 申请上传链接（本地文件）----------
    async def create_batch(self, filename: str) -> dict:
        """POST /api/v4/file-urls/batch → {batch_id, upload_url}"""
        payload = {
            "enable_formula": self.settings.mineru_enable_formula,
            "enable_table": self.settings.mineru_enable_table,
            "is_ocr": self.settings.mineru_ocr,
            "language": "ch",
            "model_version": self.settings.mineru_model_version,
            "files": [{"name": filename}],
        }
        last_err: Exception | None = None
        for attempt in range(REQUEST_RETRIES):
            try:
                async with httpx.AsyncClient(timeout=30) as client:
                    resp = await client.post(
                        f"{self.base}/api/v4/file-urls/batch", json=payload, headers=self._headers
                    )
            except httpx.HTTPError as e:
                last_err = e
                await _backoff(attempt)
                continue
            if resp.status_code >= 500:
                # 服务端瞬时错误：重试
                last_err = MinerUError(f"MinerU create_batch http {resp.status_code}")
                await _backoff(attempt)
                continue
            data = self._safe_json(resp, "create_batch")
            if data.get("code") != 0:
                raise MinerUError(
                    f"MinerU create_batch failed: {resp.status_code} {data.get('msg') or data}"
                )
            inner = data.get("data") or {}
            if not isinstance(inner, dict):
                raise MinerUError(f"MinerU create_batch: unexpected data {data!r}")
            batch_id = inner.get("batch_id")
            file_urls = inner.get("file_urls") or []
            if not batch_id or not file_urls:
                raise MinerUError(f"MinerU create_batch: missing batch_id/file_urls {data!r}")
            # 兼容两种返回：file_urls 为字符串数组（当前），或 [{file_url: ...}]（旧格式）
            first = file_urls[0]
            upload_url = first if isinstance(first, str) else (first or {}).get("file_url")
            if not upload_url:
                raise MinerUError(f"MinerU returned no upload url: {data!r}")
            return {"batch_id": batch_id, "upload_url": upload_url}
        raise MinerUError(f"MinerU create_batch failed after {REQUEST_RETRIES} attempts: {last_err}")

    # ---------- 2. PUT 上传文件内容（上传后自动提交任务）----------
    async def upload_file(self, upload_url: str, local_path: str) -> None:
        async with aiofiles.open(local_path, "rb") as f:
            content = await f.read()
        last_err: Exception | None = None
        for attempt in range(REQUEST_RETRIES):
            try:
                async with httpx.AsyncClient(timeout=600) as client:
                    resp = await client.put(
                        upload_url,
                        content=content,
                        headers={"Authorization": self._headers["Authorization"]},
                    )
            except httpx.HTTPError as e:
                last_err = e
                await _backoff(attempt)
                continue
            if resp.status_code in (200, 201):
                return
            last_err = MinerUError(f"MinerU upload failed: {resp.status_code}")
            await _backoff(attempt)
        raise MinerUError(f"MinerU upload failed after {REQUEST_RETRIES} attempts: {last_err}")

    # ---------- 3. 轮询批量结果 ----------
    async def poll(self, batch_id: str) -> dict:
        """GET /api/v4/extract-results/batch/{batch_id} → 提取结果项（state/full_zip_url/err_msg）。

        兼容两种响应结构（实测当前为「新格式」）：
        - 新格式: data 为 dict: {"batch_id": ..., "extract_result": [{...}]}
        - 旧格式: data 为数组: [{...}]

        网络瞬时故障（连接/读超时、5xx、连接重置）自动退避重试：
        MinerU 平台任务在后台继续运行，一次轮询抖动不应判定任务失败。
        """
        last_err: Exception | None = None
        for attempt in range(POLL_RETRIES):
            try:
                async with httpx.AsyncClient(timeout=30) as client:
                    resp = await client.get(
                        f"{self.base}/api/v4/extract-results/batch/{batch_id}",
                        headers=self._headers,
                    )
            except httpx.HTTPError as e:
                last_err = e
                await _backoff(attempt)
                continue
            if resp.status_code >= 500:
                last_err = MinerUError(f"MinerU poll http {resp.status_code}")
                await _backoff(attempt)
                continue
            data = self._safe_json(resp, "poll")
            if data.get("code") != 0:
                raise MinerUError(
                    f"MinerU poll failed: {resp.status_code} {data.get('msg') or data}"
                )
            inner = data.get("data")
            break
        else:
            raise MinerUError(f"MinerU poll failed after {POLL_RETRIES} attempts: {last_err}")
        items: list = []
        if isinstance(inner, dict):
            # 新格式: 结果在 data.extract_result（或 extract_results）
            for key in ("extract_result", "extract_results"):
                v = inner.get(key)
                if isinstance(v, list):
                    items = v
                    break
        elif isinstance(inner, list):
            items = inner
        if items:
            first = items[0]
            return first if isinstance(first, dict) else {"state": "pending"}
        return {"state": "pending"}

    # ---------- 4. 等待完成（带总超时，超时可 checkpoint 续传）----------
    async def wait_until_done(self, batch_id: str) -> dict:
        deadline = asyncio.get_running_loop().time() + POLL_TIMEOUT
        while True:
            item = await self.poll(batch_id)
            state = item.get("state", "pending")
            if state == "done":
                return item
            if state == "failed":
                raise MinerUError(f"MinerU task failed: {item.get('err_msg')}")
            if asyncio.get_running_loop().time() > deadline:
                raise MinerUError(f"MinerU task timeout (batch {batch_id}, state={state})")
            await asyncio.sleep(POLL_INTERVAL)

    # ---------- 5. 下载并解压 full.md ----------
    async def download_full_md(self, item: dict) -> str:
        """done 结果 → 解压 zip → 返回 full.md 文本。

        下载中断（网络/超时/zip 损坏）自动重试；结构缺失（无 full.md）为确定性失败，不重试。
        """
        zip_url = item.get("full_zip_url")
        if not zip_url:
            raise MinerUError("MinerU done but no full_zip_url")
        last_err: Exception | None = None
        for attempt in range(DOWNLOAD_RETRIES):
            try:
                async with httpx.AsyncClient(timeout=600) as client:
                    resp = await client.get(zip_url)
            except httpx.HTTPError as e:
                last_err = e
                await _backoff(attempt)
                continue
            if resp.status_code != 200:
                last_err = MinerUError(f"MinerU zip download failed: {resp.status_code}")
                await _backoff(attempt)
                continue
            try:
                with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
                    for name in zf.namelist():
                        if name.endswith("full.md"):
                            return zf.read(name).decode("utf-8", errors="replace")
            except zipfile.BadZipFile as e:
                last_err = e
                await _backoff(attempt)
                continue
            raise MinerUError("full.md not found in MinerU result zip")
        raise MinerUError(f"MinerU zip download failed after {DOWNLOAD_RETRIES} attempts: {last_err}")
