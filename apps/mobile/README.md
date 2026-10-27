# life_sys 手机端（Android）

Expo SDK 58 + React Native 0.88 + expo-router。只做 Android。界面：今日、投喂、知识库、对话、日记、设置。

`apps/mobile` 不在根 `package.json` 的 workspaces 里（Expo 依赖不进服务器 Docker 镜像和根 `bun.lock`），有自己的 `package.json` 和 `bun.lock`。`@life/shared` 直接用 `packages/shared/src` 源码：TypeScript 走 `tsconfig.json` 的 `paths`，Metro 走 `metro.config.js` 的 `resolveRequest`（shared 里 import 的 `zod` 也解析到本目录 `node_modules`，只打包一份）。

## 准备

```sh
cd apps/mobile
bun install            # 只装本目录依赖
```

`android/` 由 `expo prebuild` 生成（Continuous Native Generation），不进 git。原生配置改 `app.json`，不要手改 `android/`。

## 检查

```sh
bun run typecheck      # tsc --noEmit
bun test src           # 纯 TS 模块：API 客户端、离线队列、SSE、知识库链接、分享预填
```

`bun test` 要能从 `packages/shared` 解析到 `zod`，所以仓库根目录也要 `bun install` 过一次（主 checkout 本来就装了）。

## 打包 APK

需要 JDK 17 和 Android SDK（compileSdk 37、NDK 27.1；NDK 缺了 Gradle 会自动下载）。

```sh
cd apps/mobile
npx expo prebuild --platform android
# SDK 位置：设 ANDROID_HOME，或写 android/local.properties
echo "sdk.dir=$HOME/Library/Android/sdk" > android/local.properties
cd android
./gradlew assembleRelease   # 自带 JS bundle，可以脱离电脑运行
```

Maven Central（repo.maven.apache.org）在本机网络下 TLS 握手会被断开，Gradle 报 `Remote host terminated the handshake` / `Plugin org.jetbrains.kotlin.jvm was not found`。这时加阿里云镜像的 init 脚本（只对这次构建生效）：

```sh
./gradlew assembleRelease -I ../scripts/gradle-mirrors.init.gradle
```

产物：

- `android/app/build/outputs/apk/release/app-release.apk`：**装这个**。JS 已打进包里。签名用的是 Expo 模板自带的 debug keystore，只适合自己装，不能上架。
- `android/app/build/outputs/apk/debug/app-debug.apk`（`./gradlew assembleDebug`）：开发用，启动时要连电脑上的 Metro（`npx expo start`，同一局域网或 `adb reverse tcp:8081 tcp:8081`），单独装到手机上会白屏报错。

## 装到手机

手机打开「开发者选项 → USB 调试」，连上电脑：

```sh
adb devices
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

## 首次使用：拿 token

1. 电脑浏览器打开网页版 → 设置 → 机器，新建一台名字叫 `android` 的机器。
2. 页面会显示一次明文 token，复制下来（可以发到手机剪贴板）。
3. 手机打开「人生系统」，服务器地址默认 `https://life.nebu1a.cloud`，粘贴 token，点「测试连接」，看到「本机是 android」后点「保存」。

token 存在 `expo-secure-store`（Android Keystore 加密）。所有请求带 `Authorization: Bearer <token>`；知识库图片也用这个头加载，外站图片不带。网页里吊销这台机器后，手机会提示重新填写。

## 功能说明

- **今日**：`GET /api/overview` 的每日任务，一键打卡（`POST /api/logs`，`goalId` + `amount: 1` + `clientId`）；快速记录；今日记录。
- **投喂**：文字 / 链接 / 图片 → `POST /api/kb/inbox`（有图片时 multipart），「立即消化」默认开。系统分享菜单里选「人生系统」（文字、链接、单张图片）会打开这里并预填。下面是消化任务列表，排队或消化中时每 3 秒刷新。
- **知识库**：目录树（wiki → raw → 其他），搜索（命中词高亮），文件页渲染 markdown，`[[双链]]` 和相对链接都跳到应用内，页尾反链。
- **对话**：`POST /api/chat` 流式（`expo/fetch` 读 `ReadableStream` + shared 的 `createSseParser` / `parseChatEvent`）。工具调用显示成卡片，结构性改动等你点「同意 / 拒绝」后走 `POST /api/chat/confirm`。右上角「结束对话」会让服务器写 agent 笔记。
- **日记**：心情、精力 1–10 和正文 → `POST /api/journal`。
- **离线**：记录、日记、投喂先直接发；连不上或服务器 5xx 时存进本地队列（AsyncStorage，带 `clientId`），联网或回到前台时按顺序补发，服务器按 `clientId` 去重。被服务器拒收（4xx）的留在「设置 → 待发送」里，可以删除。对话不进离线队列。

## 结构

```
src/
  app/                 expo-router 页面
    _layout.tsx        分享 intent → react-query → 会话 → 主题
    (tabs)/            今日 index、投喂 inbox、知识库 kb、对话 chat、日记 journal
    kb/file.tsx        知识库文件
    chat/[id].tsx      单个对话（id=new 新建）
    settings.tsx       服务器地址、token、离线队列
  lib/                 纯 TS，可 bun test
    api.ts             REST 客户端（fetch 注入）
    sse.ts             对话 SSE
    chatState.ts       对话事件 reducer
    queue.ts           离线队列
    kb.ts              目录树、搜索片段、应用内链接
    share.ts           分享内容 → 投喂表单
  session.tsx          token、API、队列、联网补发
  ui/                  组件、主题、markdown 渲染、工具调用卡片
```
