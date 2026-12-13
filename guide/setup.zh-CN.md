# Cross-Session 配置指南

[返回中文 README](../README.zh-CN.md) · [English](setup.md) / 简体中文

以下示例需要 Node.js 24 或更新版本，假设你已安装 `cross-session` 命令。若使用源码，先按[构建与测试](#构建与测试)完成构建，再将命令中的 `cross-session` 换成 `npm start --`。

## 选择语言

两个安装包都支持中英文。`-zh` 包默认使用中文，`-en` 包默认使用英文。在工作台或接收页点击「EN」或「中文」即可切换界面语言，会话原文保持不变。

启动工作台或运行 `serve` 时，可用 `--lang zh` 或 `--lang en` 指定语言。命令行参数优先于环境变量 `CROSS_SESSION_LANG`，两者均支持 `zh` 和 `en`。若都未设置，使用安装包的默认语言。

## 在一台电脑上试跑

只想搜索、预览本地会话时，运行 `cross-session --local-only` 即可禁用上传。加上 `--no-open` 可以手动打开终端打印的工作台地址。工作台监听 `127.0.0.1`，默认自动选择可用端口，也可以用 `--port` 指定。

要在本机测试完整的分享流程，先在第一个终端启动分享服务。

```sh
cross-session serve --data-dir .cross-session-shares
```

在第二个终端启动工作台，指定刚才的本机服务地址。

```sh
cross-session --share-url http://127.0.0.1:8787
```

选几条消息，预览后上传。在同一台电脑的另一个浏览器窗口打开生成的链接并下载 ZIP。上传完成后可以关闭工作台。查看链接和下载时，请保持第一个终端里的分享服务运行。

## 查找本地会话

| 来源与命令行标识 | 默认扫描位置 | 读取内容 |
| --- | --- | --- |
| Codex · `codex` | `~/.codex/` 或 `$CODEX_HOME/` | `thread_history_1.sqlite` 和 `sessions/`、`archived_sessions/` 下的 rollout 日志，含 Zstandard 压缩包与续段 |
| Claude Code · `claude-code` | `~/.claude/projects/` 或 `$CLAUDE_CONFIG_DIR/projects/` | JSONL 会话记录 |
| Hermes · `hermes` | `~/.hermes/` 或 `$HERMES_HOME/` | 根目录和 `profiles/` 下的 `state.db` |
| ZCode · `zcode` | `~/.zcode/cli/` | `db/db.sqlite` 和 `artifacts/` 下引用的图片 |
| DeepSeek Harness · `dsh` | `~/.dsh/sessions/` 或 `$DSH_HOME/sessions/` | v0 和 v4 的 JSONL 日志，含 `.zstd` 压缩包 |
| QwenPaw · `qwenpaw` | `~/.qwenpaw/workspaces/`、`~/.copaw/workspaces/`，以及已配置的 `$QWENPAW_WORKING_DIR` 和 `$COPAW_WORKING_DIR` | `history.db`、`chats.json` 和 `sessions/` 下的 JSON 快照 |

找不到会话时，打开「本地来源」查看读取异常，或添加文件、目录。有新消息写入后，点「重新扫描」。临时增加多个来源时，可以在同一条命令中多次使用 `--source`。

```sh
cross-session --local-only \
  --source "codex=$HOME/archive/codex" \
  --source "claude-code=$HOME/archive/claude"
```

工作台将通过界面添加的路径保存在 `~/.config/cross-session/sources.json` 或 `$XDG_CONFIG_HOME/cross-session/sources.json`。可以用 `--config <file>` 指定其他配置文件。`--no-default-sources` 会跳过默认扫描位置，仍会加载已保存路径和 `--source` 指定的来源。

## 自托管分享服务

任何拿到链接的人都可以查看和下载对应内容，分享服务也允许免登录上传。若只供内部使用，请把网络访问范围限制在目标群体内。工作台留在发送者的电脑上运行。

下面的示例让 Nginx 和分享服务运行在同一台机器上。请替换示例域名，并选择可写、能长期保留的数据目录。

```sh
cross-session serve --host 127.0.0.1 --port 8787 \
  --public-url https://example.test/crosssession \
  --data-dir /var/lib/cross-session
```

在已有 HTTPS 站点的 `server` 配置块中加入以下规则。`proxy_pass` 的上游地址末尾不要加斜杠，这样 Nginx 会把 `/crosssession/` 前缀一起转发给分享服务。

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

在发送者的电脑上，用同一个地址启动工作台。

```sh
cross-session --share-url https://example.test/crosssession
```

若使用独立域名，两条命令都填域名的根地址，Nginx 代理使用 `location /`。服务重启时保持访问地址和数据目录不变，原有链接可继续使用。

| 参数 | 对应环境变量 | 默认值 |
| --- | --- | --- |
| `--share-url` | `CROSS_SESSION_SHARE_URL` | `https://bloombook.cn/crosssession` |
| `serve --public-url` | `CROSS_SESSION_PUBLIC_URL` | 本机 HTTP 地址，通常为 `http://127.0.0.1:8787`。监听非回环地址时必须显式指定。 |
| `serve --data-dir` | `CROSS_SESSION_DATA_DIR` | 当前工作目录下的 `.cross-session-shares/` |

命令行参数优先于环境变量。即使已配置分享地址，`--local-only` 仍会禁用上传。

**容量限制**　单次上传的 JSON 最多为 32 MiB，包含经 Base64 编码的图片。若出现 HTTP 413，可减少勾选的消息，分几次分享。单张图片编码前不超过 24 MiB，支持 PNG、JPEG、GIF、WebP 和 AVIF。其他附件仅保留名称和类型。

## 构建与测试

在仓库根目录运行以下命令。`npm test` 会先构建项目，再运行服务和解析器测试。只需构建时可用 `npm run build`。

```sh
npm ci
npm test
npm run test:browser
```

浏览器测试在 macOS 上优先使用已安装的 Chrome。也可将 `CHROME_PATH` 设为浏览器可执行文件的路径，或运行 `npx playwright install chromium` 安装 Chromium。

在仓库根目录运行以下命令即可构建中英文两个安装包，均包含运行时依赖。

```sh
npm run release:pack
```

v0.1.19 会生成 `dist/release/cross-session-0.1.19-zh.tgz` 和 `dist/release/cross-session-0.1.19-en.tgz`。

## 发布官网

[GitHub Pages 官网](https://yangbo2002.github.io/Cross-Session/) 读取 `gh-pages` 分支的根目录。在 `main` 分支的 `website/` 目录维护网页，静态资源使用相对路径。提交并推送 `main` 的改动后，在仓库根目录执行以下命令发布网站。

```sh
git subtree push --prefix=website origin gh-pages
```

这条命令只发布静态网站。分享中转服务独立运行。
