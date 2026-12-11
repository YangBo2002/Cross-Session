export const harnesses = ["codex", "claude-code", "hermes", "zcode", "dsh", "qwenpaw"] as const;
export type Harness = (typeof harnesses)[number];

export const harnessNames: Record<Harness, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  hermes: "Hermes",
  zcode: "ZCode",
  dsh: "DeepSeek Harness",
  qwenpaw: "QwenPaw",
};
