import Link from "next/link";

const FEATURES = [
  {
    icon: "/icons/文献库.png",
    title: "文献库",
    desc: "收藏一切值得记住的资料，自动解析归档；记不住的，随时回来取用",
    href: "/library",
    cta: "进入文献库",
  },
  {
    icon: "/icons/问答.png",
    title: "智能问答",
    desc: "找不到的答案，与你的资料对话；在连续追问中深化理解、搭建框架",
    href: "/chat",
    cta: "开始对话",
  },
  {
    icon: "/icons/写作.png",
    title: "长文写作",
    desc: "初稿交给 AI，方向、取舍与打磨由你掌控，写作过程本身就是思考",
    href: "/write",
    cta: "去写作",
  },
  {
    icon: "/icons/设置.png",
    title: "灵活配置",
    desc: "自由接入 DeepSeek、阿里云百炼、MinerU 等 Key，打造属于你的环境",
    href: "/settings",
    cta: "配置中心",
  },
];

const HIGHLIGHTS = [
  "记不住的交给文献库，随时取用",
  "找不到的交给知识库，精准检索",
  "不想写的交给 AI，快速成稿",
  "但理解、判断与决策，始终由你完成",
  "广泛涉猎、深度思考、构建自己的知识框架",
  "本地私有部署，数据安全可控",
];

const FLOW = [
  {
    step: "01",
    icon: "/icons/文献库功能.png",
    title: "文献管理",
    desc: "收藏一切值得记住的资料，自动解析归档；记不住的，随时回来取用",
  },
  {
    step: "02",
    icon: "/icons/阅读分块.png",
    title: "阅读与分块标记",
    desc: "沉浸式阅读，深度参与文本块的分块与标记，让资料长出可用的结构",
  },
  {
    step: "03",
    icon: "/icons/图谱建模.png",
    title: "知识图谱建模",
    desc: "把分散的资料结构化为知识图谱，在关系中构建你自己的知识框架",
  },
  {
    step: "04",
    icon: "/icons/问答功能.png",
    title: "知识库检索问答",
    desc: "在知识库中检索、追问、对话，把一个个疑问变成真正的理解",
  },
  {
    step: "05",
    icon: "/icons/写作功能.png",
    title: "大纲式长文写作",
    desc: "AI 辅助起草，大纲式管理长文本写作，方向、取舍与打磨由你掌控",
  },
  {
    step: "06",
    icon: "/icons/逐段的溯源管理.png",
    title: "逐段溯源与关联",
    desc: "逐段材料溯源、段落间关联控制，让每一处表达都有据可依",
  },
];

export default function HomePage() {
  return (
    <div className="mx-auto max-w-6xl">
      {/* ===== Hero ===== */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-600 via-indigo-500 to-violet-500 px-8 py-16 text-white shadow-xl">
        {/* 装饰光晕 */}
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-white/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-32 -left-16 h-80 w-80 rounded-full bg-white/10 blur-3xl" />

        <div className="relative grid items-center gap-10 md:grid-cols-[1.2fr_1fr]">
          <div>
            <p className="mb-3 inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-medium tracking-wide backdrop-blur">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/icons/logo.png" alt="" aria-hidden="true" className="h-4 w-4 rounded" />
              CogniJet Lume · CJL
            </p>
            <h1 className="text-4xl font-bold leading-tight md:text-5xl">
              学习不止于记忆
              <br />
              <span className="bg-gradient-to-r from-amber-200 to-yellow-100 bg-clip-text text-transparent">
                思考不限于检索
              </span>
            </h1>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-indigo-100">
              广泛学习、深度思考、构建自己的知识框架——这是任何工具都无法替代的事。
              文献库替你记住，知识库替你寻找，AI 替你起草；
              而理解、判断与决策，始终掌握在你自己手中。
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/library"
                className="rounded-xl bg-white px-6 py-2.5 font-medium text-indigo-600 shadow transition hover:bg-indigo-50"
              >
                立即体验
              </Link>
              <Link
                href="/settings"
                className="rounded-xl border border-white/40 bg-white/10 px-6 py-2.5 font-medium text-white backdrop-blur transition hover:bg-white/20"
              >
                快速配置
              </Link>
            </div>
          </div>

          {/* 产品示意图片 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/icons/login.png"
            alt="CJL 平台示意图"
            className="hidden w-full rounded-2xl shadow-2xl ring-1 ring-white/30 md:block"
          />
        </div>
      </section>

      {/* ===== 从阅读到写作：全流程 ===== */}
      <section className="mt-12">
        <div className="text-center">
          <h2 className="text-2xl font-bold text-slate-800 md:text-3xl">
            从阅读到写作，全流程深度参与
            <span className="mx-auto mt-2 block h-1 w-12 rounded-full bg-accent" />
          </h2>
          <p className="mx-auto mt-4 max-w-2xl text-sm leading-relaxed text-slate-500">
            从基础的文献管理、深度阅读与文本分块标记，到知识库的图谱化建模、检索问答，
            再到大纲式的长文本写作管理与逐段材料溯源，贯穿全程，
            而每一处细节都由你亲手把握，让个人的思路更好地体现在文本之中。
          </p>
        </div>
        {/* 流程连接提示条 */}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs font-medium text-slate-400">
          {FLOW.map((f, i) => (
            <span key={f.step} className="flex items-center gap-2">
              <span className="text-slate-500">{f.title}</span>
              {i < FLOW.length - 1 && <span className="text-accent">→</span>}
            </span>
          ))}
        </div>
        <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FLOW.map((f) => (
            <div
              key={f.step}
              className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-100 transition hover:-translate-y-1 hover:shadow-lg"
            >
              <div className="relative aspect-video overflow-hidden bg-slate-100">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={f.icon}
                  alt={f.title}
                  className="h-full w-full object-cover object-center"
                />
                <span className="absolute left-3 top-3 rounded-md bg-slate-900/70 px-2 py-0.5 text-xs font-semibold text-white backdrop-blur">
                  {f.step}
                </span>
              </div>
              <div className="p-5">
                <h3 className="text-base font-semibold text-slate-800">{f.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-500">{f.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ===== 功能卡片 ===== */}
      <section className="mt-12">
        <h2 className="text-center text-2xl font-bold text-slate-800">
          核心功能
          <span className="mx-auto mt-2 block h-1 w-12 rounded-full bg-accent" />
        </h2>
        <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((f) => (
            <Link
              key={f.title}
              href={f.href}
              className="group rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-100 transition hover:-translate-y-1 hover:shadow-lg"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-50 p-2.5 transition group-hover:bg-indigo-100">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={f.icon} alt="" aria-hidden="true" className="h-8 w-8" />
              </div>
              <h3 className="mt-4 text-lg font-semibold text-slate-800">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-500">{f.desc}</p>
              <span className="mt-4 inline-block text-sm font-medium text-accent transition group-hover:translate-x-1">
                {f.cta} →
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* ===== 特性亮点 ===== */}
      <section className="mt-12 grid gap-8 rounded-3xl bg-white p-8 shadow-sm ring-1 ring-slate-100 lg:grid-cols-[1fr_1.4fr]">
        <div>
          <h2 className="text-2xl font-bold text-slate-800">AI 可以代劳，思考不能外包</h2>
          <p className="mt-3 text-sm leading-relaxed text-slate-500">
            CJL 把记忆、检索与起草交给工具，把你从繁琐中解放出来，
            把精力留给真正重要的部分——发现问题、提出问题、串联知识、形成自己的判断。
            你在全程中的参与和干预，才是知识真正内化的关键。
          </p>
  
        </div>
        <ul className="grid content-center gap-4 sm:grid-cols-2">
          {HIGHLIGHTS.map((h) => (
            <li key={h} className="flex items-start gap-3">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs text-emerald-600">
                ✓
              </span>
              <span className="text-sm text-slate-600">{h}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* ===== 底部 CTA ===== */}
      <section className="mt-12 rounded-3xl bg-slate-900 px-8 py-10 text-center text-white">
        <h2 className="text-2xl font-bold">把记忆交给工具，把思考留给自己</h2>
        <p className="mt-2 text-sm text-slate-400">
          收藏第一篇资料 → 建立你的知识库 → 在与 AI 的对话中深化理解，构建属于自己的框架
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            href="/library"
            className="rounded-xl bg-accent px-8 py-2.5 font-medium text-white transition hover:bg-accent-hover"
          >
            收藏第一篇资料
          </Link>
          <Link
            href="/chat"
            className="rounded-xl border border-white/20 px-8 py-2.5 font-medium text-white transition hover:bg-white/10"
          >
            开始一场深度对话
          </Link>
        </div>
      </section>
    </div>
  );
}
