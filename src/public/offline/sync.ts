// UI офлайн-режима (главный поток): плашка-индикатор в шапке, кнопка
// синка, авто-синк по появлению сети. Тестами не покрывается (конвенция
// проекта: браузерные js/css не тестируются) — проверяется приёмкой.
//
// Состояния плашки:
//  - скрыта                      — онлайн;
//  - «офлайн — N несинхронизированных» + кнопка — офлайн;
//  - «Синхронизация…»            — синк в полёте;
//  - «Конфликт — данные обновлены, проверьте счёт» — 409/422 от сервера,
//    кнопка: повторный синк (409) или пропуск упавшей операции (422);
//  - «уже активен в другой вкладке» — offline-db-locked, только чтение.
import { pendingCount, rpc, goOnline, ensureOffline } from "./offline-fetch.ts";

const csrfToken = (): string =>
    document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? "";

const plate = (): HTMLElement | null => document.getElementById("offline-plate");
const plateText = (): HTMLElement | null => document.getElementById("offline-plate-text");
const plateButton = (): HTMLElement | null => document.getElementById("offline-plate-sync");

const show = (text: string, withButton: boolean, kind: "off" | "sync" | "conflict" | "locked"): void => {
  const p = plate();
  if (!p) return;
  last = { text, withButton, kind };
  p.classList.remove("d-none", "off", "syncing", "conflict", "locked");
  p.classList.add(kind);
  p.classList.toggle("d-none", modalOpen);
  plateText()!.textContent = text;
  plateButton()!.classList.toggle("d-none", !withButton);
};

const hide = (): void => {
  last = null;
  plate()?.classList.add("d-none");
};

// пока открыта модалка (карточка игрока на телефоне — fullscreen), её
// шапка с крестиком попадает под плашку: прячем на время и восстанавливаем
let modalOpen = false;
let last: { text: string; withButton: boolean; kind: "off" | "sync" | "conflict" | "locked" } | null = null;
const restore = (): void => {
  const p = plate();
  if (!p || modalOpen || !last) return;
  p.classList.remove("d-none", "off", "syncing", "conflict", "locked");
  p.classList.add(last.kind);
  plateText()!.textContent = last.text;
  plateButton()!.classList.toggle("d-none", !last.withButton);
};

// авто-повтор синка: судья кнопку не жмёт, а если сеть вернулась раньше
// сервера (или 409 разрешился на той стороне), хвост должен дотянуться сам
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const scheduleRetry = (delay = 30_000): void => {
  if (retryTimer || !navigator.onLine) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void syncNow();
  }, delay);
};

const refreshPending = async (): Promise<void> => {
  const pending = await pendingCount();
  // обычный офлайн — только полоска-индикатор и счётчик хвоста, без
  // слова «Офлайн» и кнопки: синк стартует сам по событию online
  show(pending > 0 ? `↕ ${pending}` : "", false, "off");
};

// ts упавшей операции (422): следующее нажатие кнопки пропускает её
// и досинхронизирует хвост — иначе она блокирует синк навсегда
let failedTs = 0;

/** Синк сейчас: кнопка и авто-синк по online. */
export const syncNow = async (): Promise<void> => {
  show("Синхронизация…", false, "sync");
  if (failedTs > 0) {
    // пропуск упавшей операции по решению судьи (кнопка в конфликте)
    await rpc({ op: "skipOp", ts: failedTs }).catch(() => {});
    failedTs = 0;
  }
  try {
    const r = await rpc<{ status: number; pending: number; failedTs: number }>(
        { op: "sync", csrfToken: csrfToken() });
    if (r.status === 409) {
      show("Конфликт — данные обновлены с другого устройства, повторите синк", true, "conflict");
      scheduleRetry();
      return;
    }
    if (r.status === 422) {
      failedTs = r.failedTs;
      show("Конфликт — операция не применилась; кнопка пропустит её и досинхронизирует", true, "conflict");
      return;
    }
    if (navigator.onLine) {
      // синк прошёл по сети — перехват больше не нужен, даже если
      // событие online уже прошло (сервер был недоступен без события)
      goOnline();
      hide();
      return;
    }
    await refreshPending();
  } catch {
    scheduleRetry();
    await refreshPending();
  }
};

export const installSyncUi = (): void => {
  window.addEventListener("badmr:offline-mode", (event: Event) => {
    const detail = (event as CustomEvent<string>).detail;
    if (detail === "online") {
      hide();
    } else if (detail === "locked") {
      show("Офлайн-режим уже активен в другой вкладке", false, "locked");
    } else {
      void refreshPending();
    }
  });
  // локальная БД не поднялась: без причины на плашке страница выглядит
  // живой, но таблица игроков и всё остальное молча не рендерятся
  window.addEventListener("badmr:offline-error", (event: Event) => {
    show(`Офлайн недоступен: ${(event as CustomEvent<string>).detail}`, false, "off");
  });
  // сеть вернулась: сначала авто-синк, перехватчик снимется сам после 200
  window.addEventListener("online", () => void syncNow());
  // мутация в офлайне: обновляем счётчик и пробуем синк без события
  // online — перехват мог включиться от разового сбоя при живой сети,
  // тогда без этого хвост не уйдёт никогда (регрессия приёмки 07.12:
  // матч остался в журнале планшета, таблица у всех устарела)
  window.addEventListener("badmr:pending", (event: Event) => {
    const pending = (event as CustomEvent<number>).detail;
    show(pending > 0 ? `↕ ${pending}` : "", false, "off");
    // короткая пауза: судья сохраняет геймы пачкой, синкаем после серии
    if (pending > 0 && navigator.onLine) scheduleRetry(2_000);
  });
  plateButton()?.addEventListener("click", () => void syncNow());
  // страница открылась уже в авиарежиме: событие offline не придёт
  if (navigator.onLine === false) {
    void refreshPending();
  } else {
    // хвост из прошлой сессии: перехват остался активен после сбоя,
    // события online не было — досинхронизируем при загрузке страницы
    void ensureOffline()
        .then(async () => {
          if (navigator.onLine && (await pendingCount()) > 0) void syncNow();
        })
        .catch(() => {});
  }
  // события bootstrap всплывают: любая модалка на время открытия прячет
  // плашку (иначе её fullscreen-шапка с крестиком уезжает под плашку)
  document.addEventListener("show.bs.modal", () => {
    modalOpen = true;
    plate()?.classList.add("d-none");
  });
  document.addEventListener("hidden.bs.modal", () => {
    modalOpen = false;
    restore();
  });
};
