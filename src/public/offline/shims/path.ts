// Шим node:path для офлайн-бандла: репозитории вызывают join только
// при «открытии файла» — в воркере конструктор драйвера возвращает
// живую БД раньше, но сам вызов происходит и должен не падать.
export default {
  join: (...parts: string[]): string => parts.join("/").replace(/\/+/g, "/"),
  resolve: (...parts: string[]): string => "/" + parts.join("/").replace(/^\/+|\/+/g, ""),
  dirname: (p: string): string => p.split("/").slice(0, -1).join("/") || "/",
  basename: (p: string): string => p.split("/").pop() ?? "",
};
