import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Express, { type Express as App } from "express";
import path from "node:path";
import IndexRouter from "../../src/routes/index.ts";
import type { AddressInfo } from "node:net";

const app: App = Express();
app.set("views", path.resolve(import.meta.dirname, "../../src/public/views"));
app.set("view engine", "ejs");
app.locals.jsVer = () => 0;
app.use((req, res, next) => {
  (req as unknown as { useragent: { isDesktop: boolean } }).useragent = { isDesktop: true };
  (req as unknown as { isAuthenticated: () => boolean }).isAuthenticated = () => true;
  (req as unknown as { user: { id: number } }).user = { id: 1 };
  res.locals.csrfToken = "test";
  next();
});
app.use("/", IndexRouter);

const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

describe("Офлайн-заглушка", () => {
  it("GET /offline — 200, объясняет отсутствие сети", async () => {
    const res = await fetch(`${base}offline`);
    assert.strictEqual(res.status, 200);
    const html = await res.text();
    // страница видна судье без сети: текст объясняет, что открывать
    assert.match(html, /офлайн|offline/i);
  });
});
