import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

// Клиентская сборка офлайн-режима. Сервер не бандлится никогда:
// только два артефакта в src/public — воркер с расчётным слоем и
// модуль главного потока. Браузер не исполняет .ts, поэтому
// сервисы собираются здесь с подменой драйвера БД.

const pub = path.join(process.cwd(), "src", "public");
const offline = path.join(pub, "offline");

// WASM-бинарник пакета отдаётся статикой как есть; locateFile в драйвере
// указывает на /offline/sqlite3.wasm
const wasmSrc = path.join(process.cwd(), "node_modules", "@sqlite.org", "sqlite-wasm", "dist", "sqlite3.wasm");
fs.mkdirSync(offline, { recursive: true });
fs.copyFileSync(wasmSrc, path.join(offline, "sqlite3.wasm"));

// подмена драйвера на любой глубине: сервисы и репозитории импортируют
// ../db.ts, ../../db.ts и т.д. — все сводятся к WASM-драйверу
const dbAlias = {
  name: "db-alias",
  setup(build: esbuild.PluginBuild) {
    build.onResolve({ filter: /\/db\.ts$/ }, () => ({
      path: path.join(offline, "sqlite-driver.ts"),
    }));
  },
};

const common = {
  bundle: true,
  format: "esm" as const,
  target: "es2022",
  minify: false,
  sourcemap: false,
  logLevel: "info" as const,
  alias: { "@db": path.join(offline, "sqlite-driver.ts") },
  plugins: [dbAlias],
};

await esbuild.build({
  ...common,
  entryPoints: [path.join(offline, "db-worker.ts")],
  outfile: path.join(pub, "js", "offline-worker.js"),
});

await esbuild.build({
  ...common,
  entryPoints: [path.join(offline, "offline-main.ts")],
  outfile: path.join(pub, "js", "offline-bundle.js"),
});

console.log("build:client — готово");
