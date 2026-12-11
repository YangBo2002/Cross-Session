# Cross-Session

从本机的 Codex、Claude Code、Hermes、ZCode、DeepSeek Harness 和 QwenPaw 会话中搜索并选取消息。可以跨会话选择，发布为一个链接。收件人在浏览器查看，或下载包含 JSON 和逐会话 Markdown 的 ZIP。

## 在同一台 Mac 体验

需要 Node.js 24 或更新版本。首次在源码目录执行：

```sh
npm ci
npm run build
```

在第一个终端启动分享服务，并指定保留分享内容的目录：

```sh
npm start -- serve --data-dir .cross-session-shares
```

在第二个终端启动发送者的工作台：

```sh
npm start -- --share-url http://127.0.0.1:8787
```

浏览器会打开工作台。可以搜关键词，也可以用来源、项目和日期筛选。选中消息后点 **预览并分享**，确认内容，再点 **上传并复制链接**。关闭发送者终端后，可在另一个浏览器窗口打开链接和下载 ZIP。分享服务在第一个终端独立运行。

搜索结果会展示正文命中片段。点击结果可跳到对应消息，子代理消息所在的分支会自动展开。按住 `Shift` 勾选可以连续选择同一会话或分支里的消息，也可点「补选上下文」选上前后各一条。

会话上方的「查看已选」和「清空本会话」只作用于当前会话。右下角「管理已选会话」旁一直显示已选会话总数和消息总数，切换会话时保留这两个总数。可以在汇总里查看某个会话的选中消息、移除整组、清空全部或预览并分享。

「全选本会话」勾选当前会话里的所有记录，之后可逐条撤选。「快速选择」每页最多显示 24 条提问摘要，完整提问和回复可以按需展开。较长的回复列表每页显示 8 条。勾选提问时会一起选中关联回复，切换页码会保留勾选。Codex 分页历史和 ZCode 优先使用来源提供的关联，其他记录按对话顺序匹配。

预览时可填写分享说明。接收页和 ZIP 展示你选中的消息。

仅需查看本地会话时，执行 `npm start -- --local-only`。支持用 `--no-open` 打印地址并手动打开。

## 安装并启动

需要 Node.js 24 或更新版本。下载 `cross-session-0.1.18.tgz` 后，在安装包所在目录运行以下命令。[GitHub Releases](https://github.com/YangBo2002/Cross-Session/releases)

```sh
npm install -g ./cross-session-0.1.18.tgz
cross-session
```

也可以用一条命令直接下载并启动：

```sh
npx -y https://github.com/YangBo2002/Cross-Session/releases/download/v0.1.18/cross-session-0.1.18.tgz
```

工作台默认把主动上传的分享发到 `https://bloombook.cn/crosssession`。可以设置环境变量 `CROSS_SESSION_SHARE_URL` 作为自己的默认地址，也可以给本次启动传入 `--share-url` 覆盖它：

```sh
cross-session --share-url https://share.example.test
```

仅扫描和查看本机会话时，可以运行 `cross-session --local-only`。收件人可以直接在浏览器查看分享链接。

### 让 Agent 启动 Cross-Session

在能执行本机命令的 Agent 中发送：

> 帮我在这台电脑上启动 Cross-Session，把工作台链接发给我。

Agent 可以运行 `cross-session --no-open`，保持进程运行，并返回终端输出的 `http://127.0.0.1:端口` 地址。如果找不到命令，先按上面的步骤安装。如果用户指定了中转地址，启动时传入 `--share-url`。

用户打开工作台后，可以自己勾选消息、预览并确认上传。

## 从源码打包

在已构建的项目中创建 npm 安装包：

```sh
mkdir -p dist/release
npm pack --pack-destination dist/release
```

生成的 `.tgz` 随附运行所需的 npm 依赖，可以附到 GitHub Release 或直接交付给发送者。

## 独立运行分享服务

在收件人可访问的机器上执行 `cross-session serve`。例如，在反向代理后监听：

```sh
cross-session serve --host 127.0.0.1 --port 8787 \
  --public-url https://share.example.test \
  --data-dir /path/to/persistent/cross-session
```

把 `--public-url` 换成收件人可访问的地址，并让反向代理把请求转到 8787 端口。也可以挂在已有站点的子路径下，例如 `https://example.test/crosssession`。发送端的 `--share-url` 使用包含该路径的地址，代理转发时保留原始路径。对应的 Nginx 站点配置如下：

```nginx
location = /crosssession {
    return 308 /crosssession/$is_args$args;
}

location ^~ /crosssession/ {
    client_max_body_size 32m;
    gzip on;
    gzip_min_length 1024;
    gzip_types application/json text/javascript application/javascript text/css;
    gzip_vary on;
    proxy_pass http://127.0.0.1:8787;
}
```

保持分享服务运行并持久化数据目录。重启后原链接可继续使用。单份分享上限为 32 MiB。当前分享以持链接访问为准，适合私域内测。

`CROSS_SESSION_SHARE_URL`、`CROSS_SESSION_PUBLIC_URL` 和 `CROSS_SESSION_DATA_DIR` 可分别代替对应的启动参数。

## 会话来源

| 来源 | 自动发现位置和格式 |
| --- | --- |
| Codex | `$CODEX_HOME` 下的 SQLite 分页历史及其续段，以及 `sessions` 和 `archived_sessions` 下的 rollout JSONL 和 Zstandard 归档。默认使用 `~/.codex` |
| Claude Code | `$CLAUDE_CONFIG_DIR/projects` 下的本地 JSONL，默认使用 `~/.claude` |
| Hermes | 默认或 `HERMES_HOME` 下的 `state.db`，包含其 `profiles` 目录里的数据库 |
| ZCode | `~/.zcode/cli/db/db.sqlite` 中的会话、消息和内容片段，以及 `~/.zcode/cli/artifacts` 中的图片附件 |
| DeepSeek Harness | `$DSH_HOME/sessions`，默认使用 `~/.dsh`。读取 v0、v4 的 JSONL 和 Zstandard 日志 |
| QwenPaw | `~/.qwenpaw/workspaces`、`~/.copaw/workspaces` 或配置的工作区。读取 `history.db` 和会话 JSON 快照 |

在工作台的「本地来源」添加自定义目录或文件，也可以多次传入 `--source <harness>=<path>`。受支持的 harness 标识为 `codex`、`claude-code`、`hermes`、`zcode`、`dsh` 和 `qwenpaw`。自定义路径保存在 `~/.config/cross-session/sources.json`，也支持 `XDG_CONFIG_HOME` 或 `--config`。

Codex 子代理会折叠在主会话的启动位置。搜索子代理昵称或消息内容会找到主会话。旧日志仅保存父子关系时，按创建时间放置子代理记录。

工具记录默认收起，连续的独立工具活动合并在同一个入口。接收页在展开工具记录后才加载该会话的工具详情。消息里的工具记录默认随选中的消息分享，可整组取消。选中启动记录以后，可以勾选「随消息分享子代理记录」。消息内可读取的本机图片和内嵌图片随该消息发布，在会话、预览和接收页均可查看。原图已移走时，界面会显示图片不可用。ZIP 包含图片原文件、逐会话 Markdown 和分享 JSON。其他附件以名称和类型记录。

工作台、分享预览和接收页使用同一套 Markdown 渲染，支持表格、代码高亮、任务列表、脚注和图片。窄屏上的宽表格可以横向滚动。

## 验证

- `npm test` 构建并验证六种格式、检索、来源配置、上传失败后重试、内容一致性，以及发送端关闭和服务端重启后的可访问性。
- `npm run test:browser` 使用 Chrome 完整验证跨会话勾选、预览、上传重试、独立浏览器上下文查看和下载。macOS 优先使用本机 Chrome。其他环境可指定 `CHROME_PATH`，或先运行 `npx playwright install chromium`。
