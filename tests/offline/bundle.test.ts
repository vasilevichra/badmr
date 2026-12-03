// Бандл исполняется в браузерном воркере/на странице — node-глобалов там
// нет, а сервисы их используют (setImmediate в rating.ts). Полифил
// пришивается баннером сборки (build-client.ts); тест ловит класс ошибок
// «в node-тестах зелено, в браузере ReferenceError».
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const pub = path.join(process.cwd(), "src", "public", "js");
const MARKER = "badmr:setImmediate-polyfill";

describe("Сборка офлайн-бандлов", () => {
  for (const bundle of ["offline-worker.js", "offline-bundle.js"]) {
    it(`${bundle}: содержит полифил setImmediate (в воркере его нет)`, () => {
      const code = fs.readFileSync(path.join(pub, bundle), "utf8");
      assert.ok(code.includes(MARKER), `баннер-полифил не попал в ${bundle} — пересобери npm run build:client`);
    });
  }
});
