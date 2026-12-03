// UI офлайн-режима (главный поток): плашка-индикатор в шапке, кнопка
// синка, авто-синк по появлению сети. Тестами не покрывается (конвенция
// проекта: браузерные js/css не тестируются) — проверяется приёмкой.
//
// Состояния плашки:
//  - скрыта                      — онлайн;
//  - «офлайн — N несинхронизированных» + кнопка — офлайн;
//  - «Синхронизация…»            — синк в полёте;
//  - «Конфликт — данные обновлены, проверьте счёт» — 409/422 от сервера.
import { pendingCount, rpc, goOnline } from "./offline-fetch.ts";

const csrfToken = (): string =>
    document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? "";

const plate = (): HTMLElement | null => document.getElementById("offline-plate");
const plateText = (): HTMLElement | null => document.getElementById("offline-plate-text");
const plateButton = (): HTMLElement | null => document.getElementById("offline-plate-sync");

const show = (text: string, withButton: boolean, kind: "off" | "sync" | "conflict"): void => {
  const p = plate();
  if (!p) return;
  p.classList.remove("d-none", "off", "syncing", "conflict");
  p.classList.add(kind === "sync" ? "syncing" : kind);
  plateText()!.textContent = text;
  plateButton()!.classList.toggle("d-none", !withButton);
};

const hide = (): void => plate()?.classList.add("d-none");

const refreshPending = async (): Promise<void> => {
  const pending = await pendingCount();
  show(pending > 0 ? `Офлайн — ${pending} несинхронизированных` : "Офлайн", true, "off");
};

/** Синк сейчас: кнопка и авто-синк по online. */
export const syncNow = async (): Promise<void> => {
  show("Синхронизация…", false, "sync");
  try {
    const r = await rpc<{ status: number; pending: number }>({ op: "sync", csrfToken: csrfToken() });
    if (r.status === 409 || r.status === 422) {
      show("Конфликт — данные обновлены, проверьте счёт", true, "conflict");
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
    await refreshPending();
  }
};

export const installSyncUi = (): void => {
  window.addEventListener("badmr:offline-mode", (event: Event) => {
    if ((event as CustomEvent<string>).detail === "online") {
      hide();
    } else {
      void refreshPending();
    }
  });
  // сеть вернулась: сначала авто-синк, перехватчик снимется сам после 200
  window.addEventListener("online", () => void syncNow());
  plateButton()?.addEventListener("click", () => void syncNow());
  // страница открылась уже в авиарежиме: событие offline не придёт
  if (navigator.onLine === false) {
    void refreshPending();
  }
};
