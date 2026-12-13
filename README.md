<div align="center">

<img src="website/mark.svg" width="58" height="58" alt="">

# Cross-Session

**Pick messages from different AI sessions. Share them in one link.**

English · [简体中文](README.zh-CN.md) · [Website](https://cross-session.leanoatmeal2.chatgpt.site/?lang=en) · [Releases](https://github.com/YangBo2002/Cross-Session/releases) · [Self-hosting](guide/setup.md)

</div>

Codex helped you figure out why the dashboard calls `GET /me` twice. You verified the fix in Claude Code. Pick the diagnosis from one session and the test results from the other. Your teammate can read both in a browser.

Cross-Session searches local conversations from **Codex, Claude Code, Hermes, ZCode, DeepSeek Harness and QwenPaw**.

![The local workbench with messages selected across two sessions](website/images/workbench-en.jpg)

## Try it in one command

You'll need [Node.js 24 or later](https://nodejs.org/). Run this in your terminal.

```sh
npx -y https://github.com/YangBo2002/Cross-Session/releases/download/v0.1.19/cross-session-0.1.19-en.tgz
```

A local workbench opens in your browser. Keep the terminal running while you pick messages.

The `-en` package starts in English and `-zh` starts in Chinese. Click **中文** or **EN** to switch at any time. Your messages stay in their original language.

<details>
<summary>Install once and launch with <code>cross-session</code></summary>

```sh
npm install -g https://github.com/YangBo2002/Cross-Session/releases/download/v0.1.19/cross-session-0.1.19-en.tgz
cross-session
```

For a workbench with uploads disabled, run `cross-session --local-only`. Choose the startup language with `--lang en` or `--lang zh`, or set `CROSS_SESSION_LANG` to `en` or `zh`.

</details>

<details>
<summary>Prefer to ask your coding agent? Copy this prompt.</summary>

> Install and start Cross-Session on this machine. Check that Node.js is version 24 or newer. Run `npm install -g https://github.com/YangBo2002/Cross-Session/releases/download/v0.1.19/cross-session-0.1.19-en.tgz`, then `cross-session --no-open`. If the global install directory is read-only, use a user-writable prefix. Keep the process running, verify that the local page opens and send me its URL. I'll select the messages, review them and decide what to upload.

</details>

## From a question to a shareable link

1. **Find a message.** Press `⌘ K` or `Ctrl K` and search for a phrase. Click a result to jump to the match.
2. **Pick the useful parts.** Select individual messages or open **Quick select** to pick prompts with their replies. Expand the replies to read them first. Switch sessions to add more messages to the same link.
3. **Review and send.** Open **Preview & share**, edit the title and add an optional note. Click **Upload & copy link** when you're ready.

![Quick selection groups questions with their replies](website/images/quick-en.jpg)

### What gets uploaded?

Search and selection happen locally. When you upload, readable images and tool calls go with the selected messages. Collapsed tool calls are included by default. Uncheck **Include tool calls** on a message to leave them out.

The default share server is `https://bloombook.cn/crosssession`. **Anyone with the link can read and download the share.** For internal use, you can [host your own server](guide/setup.md#host-a-share-server).

## What your teammate gets

Your teammate can open the link on a phone or computer without installing anything. They can switch between sessions, copy code or choose **Download ZIP** for one Markdown file per session, images and JSON. You can close the workbench after uploading. The link works while the share server stays online and keeps the data.

![A shared conversation with tabs for the diagnosis and regression test](website/images/reader-en.jpg)

## More control

- **Missing a session?** Open **Local sources** to add a file or folder for a supported tool. See [locations and formats](guide/setup.md#find-local-sessions).
- **Sharing most of a conversation?** Use **Select all**, then uncheck individual messages. Hold `Shift` to select a range. **Deselect all** clears only the current session.
- **Running your own service or contributing?** See the [setup, build and test guide](guide/setup.md).
