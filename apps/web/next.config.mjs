/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // 桌面打包需要：产出可独立运行的 .next/standalone（Electron 以子进程启动）
  output: "standalone",
};

export default nextConfig;
