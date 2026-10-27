// Metro：让 @life/shared 直接解析到 packages/shared 源码。
// apps/mobile 不在根 workspace 里（Expo 依赖不进服务器镜像），所以不走 node_modules 链接。
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const sharedRoot = path.resolve(projectRoot, "../../packages/shared");

const config = getDefaultConfig(projectRoot);

config.watchFolders = [...(config.watchFolders ?? []), sharedRoot];
// shared 源码里 import 的第三方包（zod）一律从本目录的 node_modules 找
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, "node_modules")];

const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstream ?? context.resolveRequest;
  if (moduleName === "@life/shared") {
    return { type: "sourceFile", filePath: path.join(sharedRoot, "src/index.ts") };
  }
  // shared 里的 zod 也用本目录那一份，保证只有一个 zod 实例
  if (moduleName === "zod" && context.originModulePath.startsWith(sharedRoot + path.sep)) {
    return resolve({ ...context, originModulePath: path.join(projectRoot, "index.js") }, moduleName, platform);
  }
  return resolve(context, moduleName, platform);
};

module.exports = config;
