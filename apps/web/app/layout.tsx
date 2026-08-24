import type { Metadata } from "next";
import "./globals.css";
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "katex/dist/katex.min.css";

export const metadata: Metadata = {
  title: "CJL - PDF 知识管理",
  description: "类 Zotero 的 PDF 文献管理与知识库构建",
  icons: {
    icon: "/icons/logo.png",
    apple: "/icons/logo.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
