// Шим jsdom для офлайн-бандла: JSDOM нужен импорту игроков с
// badminton4u.ru — офлайн не вызывается, достаточно оценки модуля.
export class JSDOM {
  window = { document: null };
}
