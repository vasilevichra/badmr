import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";

const pub = path.join(process.cwd(), "src", "public");

describe("PWA assets", () => {
  it("манифест — валидный JSON с именем и start_url", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(pub, "manifest.webmanifest"), "utf8"));
    assert.strictEqual(manifest.name, "Бадминтон и ром");
    assert.strictEqual(manifest.start_url, "/");
    assert.strictEqual(manifest.display, "standalone");
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0, "нет иконок");
  });

  it("service worker кеширует статику и не трогает /api", () => {
    const sw = fs.readFileSync(path.join(pub, "sw.js"), "utf8");
    assert.match(sw, /CACHE/, "нет константы версии кеша");
    assert.match(sw, /css\/index\.css/, "в precache нет основного стиля");
    assert.match(sw, /js\/index\.js/, "в precache нет основного скрипта");
    // /api — network-only: офлайн-ответы отдаёт перехватчик (задача 8), не SW
    assert.match(sw, /network-only|mode === 'navigate'|destination/, "нет стратегии по типам запросов");
    assert.match(sw, /\/api\//, "нет отсечки /api от кеша");
  });
});
