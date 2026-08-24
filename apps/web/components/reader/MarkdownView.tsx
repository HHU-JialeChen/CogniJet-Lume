"use client";

/**
 * 基于 react-markdown 的 Markdown 渲染器（双模式）。
 * - render 模式（默认）：公式（$...$ / $$...$$ 由 remark-math + rehype-katex 渲染为 KaTeX）、
 *   表格（remark-gfm + rehype-raw 渲染 MinerU 输出的原始 HTML <table>）及标准 markdown
 * - plain 模式：源码直出（<pre>），不解析公式/表格，大文档滚动与交互最流畅
 *
 * 性能说明（卡顿优化）：
 * 1. KaTeX 全量渲染整篇文档开销大（阻塞主线程数百 ms~数秒），因此提供 plain 模式手动关闭；
 * 2. components / remark / rehype 插件提到模块级（稳定引用）+ 组件用 memo 包裹：
 *    md / mode 未变化时，PdfViewer 的任何 state 变化（切 tab、缩放、选标注、拖列宽…）
 *    都不会触发 react-markdown 重建 processor 并重新解析渲染整篇文档。
 */
import ReactMarkdown, { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import katex from "katex";
import type { Pluggable } from "unified";
import { Children, memo, ReactNode, useMemo } from "react";

export type MarkdownMode = "render" | "plain";

interface MarkdownViewProps {
  md: string;
  className?: string;
  /** render：渲染公式/表格；plain：源码直出（更快） */
  mode?: MarkdownMode;
}

/**
 * 把同一行内的 $$...$$ 展开为独立成行的 fence 形式。
 * micromark 的 mathFlow 只识别「$$ 独占一行」的块级公式，
 * 单行闭合的 $$...$$ 会被降级为行内公式（无 katex-display 样式），
 * 解析器输出的 markdown 常见这种写法，故在渲染前归一化。
 * 含 HTML 标签的行（如 MinerU 的 <table>…）跳过，避免插入换行破坏标签结构。
 */
function normalizeDisplayMath(md: string): string {
  return md
    .split("\n")
    .map((line) => {
      if (line.includes("<")) return line;
      return line.replace(/\$\$(?!\$)([^$]+?)\$\$(?!\$)/g, (_, inner: string) =>
        `\n$$\n${inner.trim()}\n$$\n`
      );
    })
    .join("\n");
}

/**
 * 归一化 LaTeX 转义，使 remark-math 能识别渲染：
 * 1. 双重反斜杠还原：\\x → \x（覆盖 \\( \\) \\[ \\] \\mathcal \\text 等）；
 *    但 \\ 后跟空白 / 行尾 / & 的情形（LaTeX 表格换行与对齐符）予以保留；
 * 2. 圆括号公式 \(...\) → $...$、方括号公式 \[...\] → 独立成行的 $$...$$
 *    （remark-math 只识别 $ / $$ 语法，不识别 \( \) \[ \]）；
 * 代码块与行内代码先以占位符保护，避免误伤。
 */
export function normalizeLatexEscapes(md: string): string {
  const codes: string[] = [];
  const s = md.replace(/```[\s\S]*?```|`[^`\n]*`/g, (m) => {
    codes.push(m);
    return `\u0000CB${codes.length - 1}\u0000`;
  });
  const single = s
    .replace(/\\\\(?=[^\s&])/g, "\\") // 双反斜杠 → 单反斜杠（后跟非空白、非 &）
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
    .replace(/\\\(([^$\n]*?)\\\)/g, (_, inner: string) => `$${inner.trim()}$`);
  return single.replace(/\u0000CB(\d+)\u0000/g, (_, i: string) => codes[Number(i)] ?? "");
}

const INLINE_MATH_RE = /(\$\$[^$\n]+\$\$|\$[^$\n]+\$)/g;
const MATH_PART_RE = /^\$\$?([^$\n]+)\$\$?$/;

/** 解析器输出的常见 Unicode 数学符号 → LaTeX 命令（KaTeX 无法直接识别这些字符） */
const UNICODE_MATH_MAP: Record<string, string> = {
  "†": "\\dagger",
  "‡": "\\ddagger",
  "√": "\\checkmark",
  "✗": "\\times",
  "×": "\\times",
  "±": "\\pm",
  "≥": "\\geq",
  "≤": "\\leq",
  "≠": "\\neq",
  "→": "\\to",
  "↑": "\\uparrow",
  "↓": "\\downarrow",
};

function toLatex(source: string): string {
  return source.replace(/[†‡√✗×±≥≤≠→↑↓]/g, (ch) => UNICODE_MATH_MAP[ch]);
}

/**
 * 把字符串中的 $...$ / $$...$$ 渲染为 KaTeX。
 * 只处理 rehype-raw 解析出的原始 HTML 内部文本节点——
 * 普通 markdown 文本里的公式已由 remark-math 转成 math 节点，不会走到这里。
 * 渲染失败（如仍含无法识别的字符）时回退为原文，避免出现红色错误公式。
 */
function Mathify({ text }: { text: string }) {
  const parts = text.split(INLINE_MATH_RE);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, i) => {
        const m = MATH_PART_RE.exec(part);
        if (!m) return <span key={i}>{part}</span>;
        const display = part.startsWith("$$");
        const html = katex.renderToString(toLatex(m[1]), {
          displayMode: display,
          throwOnError: false,
        });
        if (html.includes("katex-error")) return <span key={i}>{part}</span>;
        return <span key={i} dangerouslySetInnerHTML={{ __html: html }} />;
      })}
    </>
  );
}

/** 表格单元格：纯文本子节点里的 $...$ 交给 Mathify，其余节点（已渲染的公式元素等）原样保留 */
function Cell({ children }: { children?: ReactNode }) {
  return (
    <>
      {Children.toArray(children).map((child, i) =>
        typeof child === "string" ? <Mathify key={i} text={child} /> : child
      )}
    </>
  );
}

// ---- 模块级稳定引用：避免每次渲染新建对象导致 react-markdown 重建 processor ----
const REMARK_PLUGINS: Pluggable[] = [remarkGfm, [remarkMath, { singleDollarTextMath: true }]];
const REHYPE_PLUGINS: Pluggable[] = [rehypeKatex, rehypeRaw];

const COMPONENTS: Components = {
  h1: ({ children }: { children?: ReactNode }) => (
    <h1 className="mt-5 mb-2 text-xl font-bold text-slate-900">{children}</h1>
  ),
  h2: ({ children }: { children?: ReactNode }) => (
    <h2 className="mt-4 mb-2 text-lg font-semibold text-slate-900">{children}</h2>
  ),
  h3: ({ children }: { children?: ReactNode }) => (
    <h3 className="mt-3 mb-1.5 text-base font-semibold text-slate-800">{children}</h3>
  ),
  h4: ({ children }: { children?: ReactNode }) => (
    <h4 className="mt-3 mb-1.5 text-sm font-semibold text-slate-800">{children}</h4>
  ),
  p: ({ children }: { children?: ReactNode }) => (
    <p className="my-2 text-sm leading-relaxed text-slate-700">{children}</p>
  ),
  a: ({ children, href }: { children?: ReactNode; href?: string }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-accent underline decoration-accent/40 underline-offset-2 hover:text-accent/80"
    >
      {children}
    </a>
  ),
  ul: ({ children }: { children?: ReactNode }) => (
    <ul className="my-2 list-disc space-y-1 pl-5 text-sm text-slate-700">{children}</ul>
  ),
  ol: ({ children }: { children?: ReactNode }) => (
    <ol className="my-2 list-decimal space-y-1 pl-5 text-sm text-slate-700">{children}</ol>
  ),
  li: ({ children }: { children?: ReactNode }) => <li className="leading-relaxed">{children}</li>,
  blockquote: ({ children }: { children?: ReactNode }) => (
    <blockquote className="my-2 border-l-4 border-slate-300 pl-3 text-slate-600">
      {children}
    </blockquote>
  ),
  code: ({ className: cl, children }: { className?: string; children?: ReactNode }) => {
    // 行内代码
    if (!cl) {
      return (
        <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-rose-600">
          {children}
        </code>
      );
    }
    // 代码块（```lang）
    return (
      <pre className="my-3 overflow-auto rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">
        <code className={cl}>{children}</code>
      </pre>
    );
  },
  table: ({ children }: { children?: ReactNode }) => (
    <div className="my-3 overflow-x-auto">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }: { children?: ReactNode }) => (
    <thead className="bg-slate-50">{children}</thead>
  ),
  tr: ({ children }: { children?: ReactNode }) => (
    <tr className="odd:bg-white even:bg-slate-50/60">{children}</tr>
  ),
  th: ({ children }: { children?: ReactNode }) => (
    <th className="border border-slate-200 px-2 py-1 text-left font-semibold text-slate-700">
      <Cell>{children}</Cell>
    </th>
  ),
  td: ({ children }: { children?: ReactNode }) => (
    <td className="border border-slate-200 px-2 py-1 text-slate-700">
      <Cell>{children}</Cell>
    </td>
  ),
  hr: () => <hr className="my-3 border-slate-200" />,
  // MinerU 图片未持久化，按需求不渲染（避免破图）
  img: () => null,
};

function MarkdownViewInner({ md, className, mode = "render" }: MarkdownViewProps) {
  const normalized = useMemo(() => normalizeDisplayMath(normalizeLatexEscapes(md)), [md]);

  if (mode === "plain") {
    // 源码直出：不解析公式/表格/HTML，最快
    return (
      <div className={className ?? "px-6 py-5"}>
        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-700">
          {md}
        </pre>
      </div>
    );
  }

  return (
    <div className={className ?? "px-6 py-5"}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={COMPONENTS}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}

/**
 * memo：md / mode / className 未变化时跳过重渲染，
 * 避免父组件（PdfViewer）任意 state 变化导致整篇文档重新解析渲染。
 */
export default memo(MarkdownViewInner);
