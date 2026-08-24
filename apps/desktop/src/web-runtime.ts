/**
 * Web 运行时入口：被主进程 utilityProcess.fork 启动，
 * 用于以子进程方式运行 Next.js standalone 产物（server.js）。
 *
 * 所需环境变量由 runtime.ts 注入：
 *   ZOT_WEB_ROOT  —— standalone 产物目录（resources/web）
 *   ZOT_WEB_PORT  —— 服务端口（已确认空闲）
 */
declare const require: NodeRequire;

import path from "path";

const webRoot = process.env.ZOT_WEB_ROOT ?? "";
const webPort = process.env.ZOT_WEB_PORT ?? "32100";
if (!webRoot) {
  throw new Error("ZOT_WEB_ROOT is not set");
}

process.env.NODE_ENV = "production";
process.env.PORT = webPort;
process.env.HOSTNAME = "127.0.0.1";
// standalone 产物自带精简 node_modules，NODE_PATH 兜底让其被 resolve 到
process.env.NODE_PATH = path.join(webRoot, "node_modules");
require("module").Module._initPaths();

const serverJs = path.join(webRoot, "server.js");
require(serverJs);
