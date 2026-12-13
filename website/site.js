const $ = (selector) => document.querySelector(selector);
const repo = "https://github.com/YangBo2002/Cross-Session";
const version = "0.1.19";
const pageURL = new URL(location.href);
const param = pageURL.searchParams.get("lang");
let lang = param === "zh" || param === "en" ? param : navigator.language.startsWith("zh") ? "zh" : "en";
let step = "workbench";
let mode = "run";
let resetCopy;
const t = (zh, en) => lang === "zh" ? zh : en;
const words = [...document.querySelectorAll("[data-en]")].map(node => [node, node.textContent]);

function showDemo() {
  const active = $('[data-image="' + step + '"]');
  for (const b of document.querySelectorAll("[data-image]")) b.setAttribute("aria-pressed", String(b === active));
  const caption = active.querySelector("span").textContent;
  $(".showcase").dataset.detail = caption;
  $("#preview").alt = active.querySelector("strong").textContent + " · " + caption;
  $("#preview").src = "images/" + step + "-" + lang + ".jpg";
}

function resetButton() {
  clearTimeout(resetCopy);
  $("#copy span").textContent = mode === "agent" ? t("复制提示词", "Copy prompt") : t("复制命令", "Copy command");
  $("#copy use").setAttribute("href", "icons.svg#Copy");
}

function updateInstaller() {
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  const asset = repo + "/releases/download/v" + version + "/cross-session-" + version + "-" + $("#edition").value + ".tgz";
  const install = "npm install -g " + asset;
  const prompt = t("请帮我安装并启动 Cross-Session。确认本机有 Node.js 24 或更新版本后，运行 " + install + "，然后运行 cross-session --no-open。保持进程运行，确认本机工作台可访问，把链接发给我。由我自己选择消息和上传。",
    "Install and start Cross-Session. Check for Node.js 24 or later, run " + install + ", then run cross-session --no-open. Keep the process running, verify that the workbench opens and send me its local URL. Leave selection and upload to me.");
  $("#command").textContent = mode === "agent" ? prompt : mode === "install" ? install + "\ncross-session" : "npx -y " + asset;
  resetButton();
}

function render() {
  document.documentElement.lang = t("zh-CN", "en");
  document.title = "Cross-Session · " + t("多段 AI 对话，一条分享链接", "AI conversations. One shared link.");
  for (const [node, zh] of words) node.textContent = t(zh, node.dataset.en);
  $("#edition").value = lang;
  $("#readme").href = repo + "/blob/main/README" + t(".zh-CN", "") + ".md";
  $("#guide").href = repo + "/blob/main/guide/setup" + t(".zh-CN", "") + ".md";
  showDemo();
  updateInstaller();
}
$("#language").addEventListener("click", () => {
  lang = lang === "zh" ? "en" : "zh";
  const url = new URL(location.href);
  url.searchParams.set("lang", lang);
  history.replaceState(null, "", url);
  render();
});
for (const b of document.querySelectorAll("[data-image]")) b.addEventListener("click", () => {
  step = b.dataset.image;
  showDemo();
});
const zoom = $("#zoom");
$(".screen").addEventListener("click", () => {
  const image = $("#zoom img");
  image.src = $("#preview").src;
  image.alt = $("#preview").alt;
  zoom.showModal();
  zoom.scrollTop = 0;
});
zoom.addEventListener("click", event => { if (event.target === zoom) zoom.close(); });
$("#edition").addEventListener("change", updateInstaller);
for (const b of document.querySelectorAll("[data-mode]")) b.addEventListener("click", () => {
  mode = b.dataset.mode;
  updateInstaller();
});
$("#copy").addEventListener("click", async () => {
  resetButton();
  const command = $("#command");
  try {
    await navigator.clipboard.writeText(command.textContent);
    $("#copy span").textContent = t("已复制", "Copied");
    $("#copy use").setAttribute("href", "icons.svg#Check");
  } catch {
    const range = document.createRange();
    range.selectNodeContents(command);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    $("#copy span").textContent = t("已选中，请手动复制", "Selected. Copy manually.");
  }
  resetCopy = setTimeout(resetButton, 2600);
});
render();
