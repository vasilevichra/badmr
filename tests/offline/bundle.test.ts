// Бандл исполняется в браузерном воркере/на странице — node-глобалов там
// нет, а сервисы их используют (setImmediate в rating.ts). Полифил
// пришивается баннером сборки (build-client.ts); тест ловит класс ошибок
// «в node-тестах зелено, в браузере ReferenceError».
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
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

  // process.env должен быть вычищен define'ом сборки: голый process.env.X
  // в бандле — ReferenceError в браузере (кейс: BADMR_DATA в репозиториях)
  for (const bundle of ["offline-worker.js", "offline-bundle.js"]) {
    it(`${bundle}: не содержит обращения к process.env.*, кроме NODE_ENV`, () => {
      const code = fs.readFileSync(path.join(pub, bundle), "utf8");
      assert.ok(!/process\.env\.(?!NODE_ENV\b)\w+/.test(code),
          `${bundle}: остался голый process.env — дополни define в build-client.ts`);
    });
  }

  // sw.js и offline-bundle.js исполняются как классические скрипты
  // (SW — всегда, бандл — как fallback до type="module"): SyntaxError
  // в них убивает фичу молча — ловим парсом (кейс: TS-каст в sw.js)
  it("sw.js синтаксически валиден как классический скрипт", () => {
    const code = fs.readFileSync(path.join(pub, "..", "sw.js"), "utf8");
    new vm.Script(code, { filename: "sw.js" });
  });

  it("index.ejs подключает offline-bundle как module (изоляция скоупа от lib.js)", () => {
    const tpl = fs.readFileSync(
        path.join(process.cwd(), "src", "public", "views", "index.ejs"), "utf8");
    assert.ok(/<script type="module" src="\/js\/offline-bundle\.js/.test(tpl),
        "бандл должен подключаться с type=module — иначе top-level const бандла " +
        "конфликтует с глобальными const страницы (кейс: csrfToken в lib.js)");
  });
});
