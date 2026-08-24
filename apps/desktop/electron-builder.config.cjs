const config = {
  appId: "dev.zot.desktop",
  productName: "Zot",
  directories: {
    output: "release",
    buildResources: "assets",
  },
  files: ["dist/**/*", "assets/splash.html", "assets/logo.png", "package.json"],
  extraResources: [
    // Next.js standalone 输出（含 server.js 与精简 node_modules）
    { from: "../web/.next/standalone", to: "web" },
    // 前端静态资源（/ _next/static）
    { from: "../web/.next/static", to: "web/.next/static" },
    // public 静态资源（/icons 等；standalone 产物不会自动包含 public）
    { from: "../web/public", to: "web/public" },
    // PyInstaller 打包的后端 sidecar（目录模式）
    { from: "../api/dist/zot-api", to: "backend/zot-api" },
  ],
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    icon: "assets/icon.ico",
    artifactName: "Zot-Setup-${version}.${ext}",
    // 跳过 rcedit/signtool：无签名证书且普通用户无符号链接权限，
    // 避免 electron-builder 下载解压 winCodeSign 时失败（darwin 符号链接）
    signAndEditExecutable: false,
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    shortcutName: "Zot",
    createDesktopShortcut: true,
  },
  mac: {
    target: [{ target: "dmg", arch: ["arm64", "x64"] }],
    icon: "assets/icon.icns",
    artifactName: "Zot-${version}-${arch}.${ext}",
    category: "public.app-category.productivity",
  },
  linux: {
    target: [{ target: "AppImage", arch: ["x64"] }],
    icon: "assets/icon.png",
    artifactName: "Zot-${version}-${arch}.${ext}",
    category: "Office",
  },
  publish: null,
};

module.exports = config;
