import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const destination = join(root, "dist/release");
const modulePath = join(root, "dist/node/language.js");
const built = await readFile(modulePath, "utf8");
const marker = 'export const packageLanguage = "zh";';
if (!built.includes(marker)) throw new Error("Cannot identify the compiled language default.");
const { name, version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
await mkdir(destination, { recursive: true });

// Vary only the compiled startup default. Both packages include the same runtime language switch.
try {
  for (const lang of ["zh", "en"]) {
    const literal = 'export const packageLanguage = "' + lang + '";';
    await writeFile(modulePath, built.replace(marker, literal));
    const packed = execFileSync(process.execPath, [process.env.npm_execpath, "pack", "--ignore-scripts",
      "--json", "--pack-destination", destination], { cwd: root, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    const [record] = JSON.parse(packed);
    const filename = name + "-" + version + "-" + lang + ".tgz";
    const target = join(destination, filename);
    await rename(join(destination, record.filename), target);
    console.log(createHash("sha256").update(await readFile(target)).digest("hex"), filename);
  }
} finally {
  await writeFile(modulePath, built);
}
