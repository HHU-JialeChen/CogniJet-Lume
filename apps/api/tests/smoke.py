"""全链路冒烟测试：认证 → 文献库 → PDF 上传 → 解析 → 标注/笔记 → 分块。

每次运行使用独立临时数据库与上传目录，可重复执行。
运行: .venv\\Scripts\\python tests/smoke.py
"""
from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path

# 使用独立临时数据库与上传目录（可重复运行）
_pid = os.getpid()
os.environ["ZOT_DATABASE_URL"] = f"sqlite+aiosqlite:///{tempfile.gettempdir()}/zot_smoke_{_pid}.db"
os.environ["ZOT_UPLOAD_DIR"] = os.path.join(tempfile.gettempdir(), f"zot_uploads_{_pid}")

# 冒烟测试不调用真实外部 API：置空 key（无 ZOT_ 前缀的 alias 名）强制本地回退
os.environ["MINERU_API_KEY"] = ""
os.environ["LLM_API_KEY"] = ""
os.environ["EMBEDDING_API_KEY"] = ""

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "zot_api"))

from fastapi.testclient import TestClient  # noqa: E402

from zot_api.main import app  # noqa: E402

# 最小合法 PDF（含可解析文本，MarkItDown 回退可读）
_PDF_BYTES = (
    b"%PDF-1.4\n"
    b"1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    b"2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R"
    b"/Resources<</Font<</F1 5 0 R>>>>>>endobj\n"
    b"4 0 obj<</Length 90>>stream\n"
    b"BT /F1 18 Tf 72 700 Td (Hello World - smoke test.) Tj ET\n"
    b"endstream endobj\n"
    b"5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n"
    b"xref\n0 6\n0000000000 65535 f \n"
    b"0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n"
    b"0000000292 00000 n \n0000000416 00000 n \n"
    b"trailer<</Size 6/Root 1 0 R>>\n"
    b"startxref\n465\n%%EOF\n"
)


def main() -> int:
    with TestClient(app) as client:
        r = client.get("/api/v1/system/health")
        assert r.status_code == 200, r.text
        print("1. health:", r.json())

        username, email, password = f"smoke_{_pid}", f"smoke_{_pid}@test.local", "smoke-pass-123"
        r = client.post(
            "/api/v1/auth/register",
            json={"username": username, "email": email, "password": password},
        )
        assert r.status_code in (200, 201), r.text
        token = r.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}
        r = client.post(
            "/api/v1/auth/login", json={"username": username, "password": password}
        )
        assert r.status_code == 200 and r.json()["access_token"]
        print("2. register + login ok")

        r = client.post("/api/v1/libraries", json={"name": "Smoke Lib"}, headers=headers)
        assert r.status_code == 201, r.text
        lib_id = r.json()["id"]
        print("3. library created:", lib_id)

        files = {"file": ("smoke.pdf", _PDF_BYTES, "application/pdf")}
        r = client.post(
            "/api/v1/documents",
            files=files,
            data={"library_id": str(lib_id)},
            headers=headers,
        )
        assert r.status_code == 201, r.text
        doc_id = r.json()["id"]
        # 上传后默认不自动解析，需显式触发
        r = client.post(f"/api/v1/documents/{doc_id}/parse", headers=headers)
        assert r.status_code == 200, r.text
        print("4. pdf uploaded + parse triggered:", doc_id)

        # 等待后台解析完成（轮询 parse_status）
        status = None
        for _ in range(120):
            r = client.get(f"/api/v1/documents/{doc_id}", headers=headers)
            assert r.status_code == 200
            status = r.json()["parse_status"]
            if status in ("done", "failed"):
                break
            time.sleep(1)
        assert status == "done", f"parse failed: {r.json().get('parse_error')}"
        r = client.get(f"/api/v1/documents/{doc_id}/parsed", headers=headers)
        assert r.status_code == 200
        print("5. parsed md:", r.text[:80].replace("\n", " "))

        # ---- 标注 / 笔记 API ----
        r = client.post(
            f"/api/v1/documents/{doc_id}/annotations",
            json={
                "kind": "highlight",
                "page_index": 0,
                "rects": [{"x": 0.1, "y": 0.2, "w": 0.5, "h": 0.05}],
                "text": "This is a smoke test file.",
            },
            headers=headers,
        )
        assert r.status_code == 201, r.text
        ann_id = r.json()["id"]
        print("6. annotation created:", ann_id)

        r = client.post(
            f"/api/v1/documents/{doc_id}/notes",
            json={"target_type": "annotation", "target_id": ann_id, "content": "重点内容"},
            headers=headers,
        )
        assert r.status_code == 201, r.text
        note_id = r.json()["id"]
        print("7. note on annotation created:", note_id)

        r = client.post(
            f"/api/v1/documents/{doc_id}/notes",
            json={"target_type": "document", "content": "文档级笔记"},
            headers=headers,
        )
        assert r.status_code == 201, r.text
        print("8. document note created")

        r = client.get(f"/api/v1/documents/{doc_id}/annotations", headers=headers)
        assert r.status_code == 200 and len(r.json()) == 1
        r = client.get(f"/api/v1/documents/{doc_id}/notes", headers=headers)
        assert r.status_code == 200 and len(r.json()) == 2
        print("9. list annotations/notes ok")

        r = client.patch(f"/api/v1/annotations/{ann_id}", json={"note": "补充说明"}, headers=headers)
        assert r.status_code == 200 and r.json()["note"] == "补充说明"
        print("10. annotation update ok")

        r = client.patch(f"/api/v1/notes/{note_id}", json={"content": "修改后笔记"}, headers=headers)
        assert r.status_code == 200 and r.json()["content"] == "修改后笔记"
        print("11. note update ok")

        # 删除标注应连带删除挂载笔记（1 条 annotation 笔记 + 1 条 document 笔记）
        r = client.delete(f"/api/v1/annotations/{ann_id}", headers=headers)
        assert r.status_code == 204
        r = client.get(f"/api/v1/documents/{doc_id}/notes", headers=headers)
        assert r.status_code == 200 and len(r.json()) == 1
        print("12. annotation delete cascades note")

        # ---- 分块 API ----
        r = client.post(f"/api/v1/documents/{doc_id}/chunks/auto", headers=headers)
        assert r.status_code == 200, r.text
        auto_chunks = r.json()
        assert len(auto_chunks) >= 1, "auto chunking should produce >=1 chunk"
        assert auto_chunks[0]["source"] == "auto" and auto_chunks[0]["char_start"] is not None
        print(
            f"13. auto chunking ok ({len(auto_chunks)} chunks):",
            auto_chunks[0]["content"][:40].replace("\n", " "),
        )

        r = client.post(
            f"/api/v1/documents/{doc_id}/chunks",
            json={"content": "手动圈选的分块内容", "source": "manual", "page_index": 0},
            headers=headers,
        )
        assert r.status_code == 201, r.text
        manual_id = r.json()["id"]
        assert r.json()["seq"] == len(auto_chunks) + 1
        print("14. manual chunk created:", manual_id)

        r = client.get(f"/api/v1/documents/{doc_id}/chunks", headers=headers)
        assert r.status_code == 200 and len(r.json()) == len(auto_chunks) + 1
        print("15. list chunks ok")

        r = client.patch(
            f"/api/v1/chunks/{manual_id}", json={"content": "编辑后的分块内容"}, headers=headers
        )
        assert r.status_code == 200 and r.json()["content"] == "编辑后的分块内容"
        print("16. chunk update ok")

        r = client.delete(f"/api/v1/chunks/{manual_id}", headers=headers)
        assert r.status_code == 204
        r = client.get(f"/api/v1/documents/{doc_id}/chunks", headers=headers)
        assert len(r.json()) == len(auto_chunks)
        print("17. chunk delete ok")

        print("\nSMOKE OK - full chain works")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
