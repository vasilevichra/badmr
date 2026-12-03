// Модуль главного потока офлайн-режима: точка сборки offline-bundle.js.
// Подключается скриптом на страницах; включает перехват запросов
// и индикатор с кнопкой синка.
import { installOfflineFetch } from "./offline-fetch.ts";
import { installSyncUi } from "./sync.ts";

installOfflineFetch();
installSyncUi();
