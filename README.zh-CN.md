<div align="center">

<img src="website/mark.svg" width="58" height="58" alt="">

# Cross-Session

**从不同 AI 会话里挑出关键消息，合成一条链接。**

[English](README.md) · 简体中文 · [官网](https://cross-session.leanoatmeal2.chatgpt.site/?lang=zh) · [下载版本](https://github.com/YangBo2002/Cross-Session/releases) · [自托管指南](guide/setup.zh-CN.md)

</div>

你用 Codex 查清了页面为什么会发两次 `GET /me` 请求，又用 Claude Code 验证了修复。同事想了解排查过程时，勾选两个会话里的关键消息，发一个链接就能把问题原因和测试结果一起讲清楚。

Cross-Session 可以搜索 **Codex、Claude Code、Hermes、ZCode、DeepSeek Harness 和 QwenPaw** 的本地会话。

![本地工作台中，来自两个会话的消息一起保留在已选列表里](website/images/workbench-zh.jpg)

## 一条命令启动

电脑需要安装 [Node.js 24 或更新版本](https://nodejs.org/zh-cn/)。在终端运行下面的命令。

```sh
npx -y https://github.com/YangBo2002/Cross-Session/releases/download/v0.1.19/cross-session-0.1.19-zh.tgz
```

浏览器会自动打开本地工作台。挑选消息时请保持终端运行。

`-zh` 安装包默认使用中文，`-en` 安装包默认使用英文。随时点击「EN」或「中文」切换界面语言，会话原文保持不变。

<details>
<summary>经常使用？安装一次，以后输入 <code>cross-session</code> 即可启动</summary>

```sh
npm install -g https://github.com/YangBo2002/Cross-Session/releases/download/v0.1.19/cross-session-0.1.19-zh.tgz
cross-session
```

只想在本机浏览会话时，运行 `cross-session --local-only` 即可禁用上传。用 `--lang zh` 或 `--lang en` 指定启动语言，也可以把环境变量 `CROSS_SESSION_LANG` 设为 `zh` 或 `en`。

</details>

<details>
<summary>也可以把这段话发给你的 Agent，让它帮你安装和启动</summary>

> 请帮我在这台电脑上安装并启动 Cross-Session。先确认 Node.js 版本为 24 或更高，然后运行 `npm install -g https://github.com/YangBo2002/Cross-Session/releases/download/v0.1.19/cross-session-0.1.19-zh.tgz`，再运行 `cross-session --no-open`。若全局安装目录不可写，请改用当前用户可写的目录。保持进程运行，确认页面能打开，把本机工作台链接发给我。消息由我自己勾选、预览和上传。

</details>

## 从搜索到分享

1. **找到对话。** 按 `⌘ K` 或 `Ctrl K` 搜一句原话，点搜索结果直接跳到对应消息。
2. **挑选消息。** 可以逐条勾选，也可以打开「快速选择」，勾选问题时一起带上回复。想核对答案就展开看。切换会话后，之前的勾选会保留。
3. **确认后发出。** 点「预览并分享」，改好标题，按需补一句说明。确认内容后，点「上传并复制链接」。

![快速选择按提问整理长会话，点开后可核对回复](website/images/quick-zh.jpg)

### 哪些内容会上传？

搜索和筛选在本机完成。确认上传时，可读取的图片和工具记录会随所选消息一起发送。工具记录即使折叠也默认包含，想略过时，取消勾选该消息下的「随消息分享工具记录」。

默认分享服务为 `https://bloombook.cn/crosssession`。**任何拿到链接的人都能查看和下载。** 需要在内网流转时，可以[自建分享服务](guide/setup.zh-CN.md#自托管分享服务)。

## 对方打开后会看到什么？

对方用手机或电脑浏览器就能打开链接，无需安装软件。可以切换会话、复制代码，也可以点「下载 ZIP」，拿到每个会话的 Markdown 文件、图片和 JSON。你关掉本地工作台后，只要分享服务仍在线并保留数据，链接就能继续访问。

![接收页中，读者可以在问题定位与回归验证两个会话间切换](website/images/reader-zh.jpg)

## 还有几件常用的事

- **找不到某条会话？** 打开「本地来源」，为已支持的工具添加目录或文件。查看[默认位置和格式](guide/setup.zh-CN.md#查找本地会话)。
- **只想去掉长对话里的几句？** 点「全选本会话」后逐条取消勾选。按住 `Shift` 可以连续选择。「取消全选」只影响当前会话。
- **想自己部署或参与开发？** 查看[配置、构建与测试指南](guide/setup.zh-CN.md)。
