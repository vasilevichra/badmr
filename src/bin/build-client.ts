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

// шимы node-builtin'ов и браузер-неподходящих модулей: до их тел офлайн
// не доходит (криптография — логин и импорт рейтингов, jsdom — импорт
// игроков), но оценка модулей должна проходить в браузере
const shimDir = path.join(offline, "shims");
const shimAlias = {
  name: "shims",
  setup(build: esbuild.PluginBuild) {
    const shim = (filter: RegExp, file: string) =>
      build.onResolve({ filter }, () => ({ path: path.join(shimDir, file) }));
    shim(/^node:path$/, "path.ts");
    shim(/^node:crypto$/, "crypto.ts");
    shim(/^crypto$/, "crypto.ts");
    shim(/^node:fs$/, "test-db.ts"); // fs доходит только через test-db — шимим сразу его
    shim(/\/test-db\.ts$/, "test-db.ts");
    shim(/^jsdom$/, "jsdom.ts");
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
  plugins: [dbAlias, shimAlias],
  // define: репозитории ветвятся по NODE_ENV — в бандле всегда прод-ветка.
  // process.env целиком → {}: репозитории вычисляют process.env.BADMR_DATA
  // в аргументах new DB(path) даже при подключённой живой БД — без stub
  // ReferenceError «process is not defined» в браузере (iOS 03.12)
  define: { "process.env": "{}", "process.env.NODE_ENV": '"browser"' },
  // в браузерном воркере setImmediate нет, а сервисы его используют
  // (пересчёт рейтинга) — без полифила запись игры офлайн падает
  banner: {
    js: "/* badmr:setImmediate-polyfill */\n" +
        "if (typeof setImmediate === 'undefined') { " +
        "globalThis.setImmediate = (fn, ...args) => setTimeout(fn, 0, ...args); }",
  },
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
