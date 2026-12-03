import type { NextFunction, Request, RequestHandler, Response } from "express";
import SyncRepo from "../repositories/sync.ts";

const handleResponse = (res: Response, data: unknown) => res.status(200).send(data);
const handleError = (res: Response, err: unknown = {}) =>
  res.status((err as { status?: number }).status || 500).send({ error: (err as Error).message });

// инкремент версии данных на каждой успешной мутации — гейт офлайн-синка;
// сбой инкремента не ломает ответ мутации (лучшее усилие)
const bumpDataVersion = (req: Request): void => {
  if (req.method === "GET") return;
  try {
    new SyncRepo().bumpVersion();
  } catch (error) {
    console.error("sync_meta: не удалось инкрементировать data_version", error);
  }
};

export default (): RequestHandler => (req: Request, res: Response, next: NextFunction) => {
  res.promise = (p: unknown) => {
    let promiseToResolve: Promise<unknown>;
    const thenable = p as { then?: unknown; catch?: unknown };
    if (typeof thenable?.then === "function" && typeof thenable?.catch === "function") {
      promiseToResolve = p as Promise<unknown>;
    } else if (typeof p === "function") {
      promiseToResolve = Promise.resolve().then(() => (p as () => unknown)());
    } else {
      promiseToResolve = Promise.resolve(p);
    }

    return promiseToResolve
        .then((data) => {
          bumpDataVersion(req);
          handleResponse(res, data);
        })
        .catch((e) => handleError(res, e));
  };

  return next();
};
