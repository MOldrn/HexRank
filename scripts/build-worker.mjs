import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);
const mime = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8", json: "application/json; charset=utf-8", svg: "image/svg+xml",
  png: "image/png", webp: "image/webp", ico: "image/x-icon", woff2: "font/woff2"
};

async function readAssets(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "server") continue;
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...await readAssets(new URL(`${entry.name}/`, directory), path));
    } else {
      const type = mime[entry.name.split(".").at(-1)];
      if (type) {
        const binary = !/^(text\/|application\/json|image\/svg)/.test(type);
        const content = await readFile(new URL(entry.name, directory), binary ? "base64" : "utf8");
        files.push([path, { type, content, binary }]);
      }
    }
  }
  return files;
}

const assets = Object.fromEntries(await readAssets(dist));
const worker = await readFile(new URL("../worker/index.js", import.meta.url), "utf8");
await mkdir(new URL("server/", dist), { recursive: true });
await writeFile(new URL("server/index.js", dist), `const assets = ${JSON.stringify(assets)};\n${worker}`);
