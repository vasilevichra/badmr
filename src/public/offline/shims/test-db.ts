// Шим test-db для офлайн-бандла: репозитории в тестовом окружении
// ссылаются на файл тестовой БД — в браузере файла нет, пути не нужны.
export const masterTestDbPath = ":memory:";

export const testDbPath = (): string => ":memory:";
