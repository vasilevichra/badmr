// Шим node:crypto для офлайн-бандла: криптография нужна логину, tg/vk
// кодам и импорту рейтингов с badminton4u — офлайн не вызывается.
// Экспортируем имена, до которых доходит оценка модулей; тела бросают.
const notAvailable = (name: string): never => {
  throw new Error(`crypto.${name} недоступен офлайн`);
};

export default {
  randomBytes: (n: number): { toString(): string } => ({
    toString: () => notAvailable("randomBytes"),
  }),
  pbkdf2Sync: (): never => notAvailable("pbkdf2Sync"),
  randomInt: (max: number): number => Math.floor(Math.random() * max),
  webcrypto: globalThis.crypto,
};
