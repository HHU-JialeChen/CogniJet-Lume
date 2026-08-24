"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { getToken } from "@/lib/api";

const PdfViewer = dynamic(() => import("@/components/reader/PdfViewer"), {
  ssr: false,
  loading: () => (
    <div className="flex h-screen items-center justify-center bg-slate-100 text-sm text-slate-400">
      阅读器加载中…
    </div>
  ),
});

export default function ReaderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [initialPageIndex, setInitialPageIndex] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    setReady(true);
    // 支持 ?page= 定位参数（0-based 页索引，例如来源跳转 /reader/12?page=3）
    const p = Number(new URLSearchParams(window.location.search).get("page"));
    if (Number.isInteger(p) && p >= 0) setInitialPageIndex(p);
  }, [router]);

  if (!ready) return null;
  return <PdfViewer documentId={Number(id)} initialPageIndex={initialPageIndex} />;
}
