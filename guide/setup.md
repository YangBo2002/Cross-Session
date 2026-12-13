# Cross-Session setup

[Back to README](../README.md) · English / [简体中文](setup.zh-CN.md)

These examples use Node.js 24 or later and the installed `cross-session` command. For a source checkout, follow [Build and test](#build-and-test) and replace `cross-session` with `npm start --`.

## Choose a language

Both packages include English and Chinese. The `-en` package defaults to English and `-zh` defaults to Chinese. Click **中文** or **EN** in the workbench or reader to change the interface language. The original messages stay intact.

For the workbench or `serve`, use `--lang en` or `--lang zh` to override the package default. The flag takes priority over the `CROSS_SESSION_LANG` environment variable, which accepts the same two values.

## Try it on one computer

For local search and preview with uploads disabled, run `cross-session --local-only`. Add `--no-open` to open the printed workbench URL yourself. The workbench binds to `127.0.0.1` on an available port. Use `--port` to choose a fixed one.

To test the full sharing flow locally, start a share server in one terminal.

```sh
cross-session serve --data-dir .cross-session-shares
```

In a second terminal, point the workbench at that server.

```sh
cross-session --share-url http://127.0.0.1:8787
```

Select a few messages, preview them and upload. Open the resulting link in another browser window on the same computer and download the ZIP. You can stop the workbench after uploading. Keep the share server running while viewing or downloading.

## Find local sessions

| Source and CLI identifier | Default location | What Cross-Session reads |
| --- | --- | --- |
| Codex · `codex` | `~/.codex/` or `$CODEX_HOME/` | `thread_history_1.sqlite` and rollout logs under `sessions/` and `archived_sessions/`, including Zstandard archives and continuation files |
| Claude Code · `claude-code` | `~/.claude/projects/` or `$CLAUDE_CONFIG_DIR/projects/` | JSONL transcripts |
| Hermes · `hermes` | `~/.hermes/` or `$HERMES_HOME/` | `state.db` at the root and under `profiles/` |
| ZCode · `zcode` | `~/.zcode/cli/` | `db/db.sqlite` and referenced images in `artifacts/` |
| DeepSeek Harness · `dsh` | `~/.dsh/sessions/` or `$DSH_HOME/sessions/` | v0 and v4 JSONL logs, including `.zstd` archives |
| QwenPaw · `qwenpaw` | `~/.qwenpaw/workspaces/` and `~/.copaw/workspaces/`, plus `$QWENPAW_WORKING_DIR` and `$COPAW_WORKING_DIR` when set | `history.db`, `chats.json` and JSON snapshots under `sessions/` |

If a session is missing, open **Local sources** to check read errors or add a file or directory. Use **Rescan** after saving new messages. For a single run, repeat `--source` for each extra location.

```sh
cross-session --local-only \
  --source "codex=$HOME/archive/codex" \
  --source "claude-code=$HOME/archive/claude"
```

The workbench saves paths added in the UI to `~/.config/cross-session/sources.json` or `$XDG_CONFIG_HOME/cross-session/sources.json`. Use `--config <file>` to choose another file. `--no-default-sources` skips the default locations but still loads saved paths and `--source` entries.

## Host a share server

Anyone with the link can read and download the share. The server accepts uploads without a login. For a private deployment, restrict network access to the intended group. Keep the workbench on the sender's computer.

In this example, Nginx and the share server run on the same host. Replace the example domain and choose a persistent, writable data directory.

```sh
cross-session serve --host 127.0.0.1 --port 8787 \
  --public-url https://example.test/crosssession \
  --data-dir /var/lib/cross-session
```

Add these locations to the site's HTTPS `server` block. Leave the trailing slash off the upstream URL in `proxy_pass` so Nginx forwards the full `/crosssession/` path.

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

On the sender's computer, use the same base URL.

```sh
cross-session --share-url https://example.test/crosssession
```

For a dedicated domain, use its root URL in both commands and proxy `location /`. Keep the same URL and data directory across restarts so existing links keep working.

| Flag | Environment variable | Default |
| --- | --- | --- |
| `--share-url` | `CROSS_SESSION_SHARE_URL` | `https://bloombook.cn/crosssession` |
| `serve --public-url` | `CROSS_SESSION_PUBLIC_URL` | Local HTTP address, normally `http://127.0.0.1:8787`. Required for a non-loopback bind address. |
| `serve --data-dir` | `CROSS_SESSION_DATA_DIR` | `.cross-session-shares/` under the working directory |

Flags take precedence over environment variables. `--local-only` disables publishing even when a share URL is configured.

**Size limits.** Each upload can contain up to 32 MiB of JSON, including base64-encoded images. For HTTP 413, split the selection into smaller shares. Individual images are limited to 24 MiB before encoding. Supported formats include PNG, JPEG, GIF, WebP and AVIF. Other attachments retain their name and type only.

## Build and test

Run these commands in the repository root. `npm test` builds the project before running the service and parser tests. For a build alone, use `npm run build`.

```sh
npm ci
npm test
npm run test:browser
```

The browser tests use Chrome on macOS when available. Set `CHROME_PATH` to a browser executable or run `npx playwright install chromium` if needed.

To build both release packages with their runtime dependencies, run this command from the repository root.

```sh
npm run release:pack
```

For v0.1.19, the output files are `dist/release/cross-session-0.1.19-en.tgz` and `dist/release/cross-session-0.1.19-zh.tgz`.

## Publish the website

[GitHub Pages](https://yangbo2002.github.io/Cross-Session/) serves the root of the `gh-pages` branch. Keep the site files in `website/` on `main` and use relative paths for assets. After committing and pushing the website changes on `main`, publish that directory from the repository root.

```sh
git subtree push --prefix=website origin gh-pages
```

This publishes only the static site. The sharing service runs independently.
