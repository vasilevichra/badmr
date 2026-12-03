// Модуль главного потока офлайн-режима: точка сборки offline-bundle.js.
// Подключается скриптом на страницах; включает перехват запросов.
// Логика синка и плашки — sync.ts (задача 10).
import { installOfflineFetch } from "./offline-fetch.ts";

installOfflineFetch();
