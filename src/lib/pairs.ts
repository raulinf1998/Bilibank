/* Emparejamiento de las dos patas de un traspaso.

   Un traspaso se guarda como dos apuntes: la salida de una cuenta y la entrada
   en otra. Para borrarlo, revertirlo o mostrarlo hace falta saber cuál es su
   pareja exacta, y por ahí se colaba un fallo: si el mismo día había dos
   traspasos iguales (misma cuenta, mismo importe), el emparejamiento por
   importe y fecha podía devolver la pata equivocada.

   Regla:

   1. Si los apuntes traen `transferId`, manda ese identificador: es la pareja
      exacta, aunque haya diez traspasos idénticos el mismo día.
   2. Si no lo traen (datos importados de otra app), se emparejan por día,
      importe opuesto y cuentas distintas. Cuando hay varias candidatas se
      emparejan en orden de creación (por `id`), de forma que cada pata tenga
      una pareja distinta y estable: nunca dos salidas con la misma entrada.

   El resultado es un mapa `id de pata → id de su pareja`, y `transferLegs`
   devuelve siempre los apuntes que de verdad forman un mismo traspaso.
*/

import type { Tx } from "./mock";

/** Apunte de traspaso: `categoryId` 0 (igual que en el resto de la app). */
export const isTransfer = (tx: Tx): boolean => tx.categoryId === 0;

/** Importe con el que dos apuntes se consideran la misma cantidad. */
const sameAmount = (a: number, b: number) => Math.abs(a + b) < 0.005;

/**
 * Pareja de cada pata de traspaso: `Map<txId, txId>` en las dos direcciones.
 *
 * Es la única fuente de verdad del emparejamiento; la usan el borrado, la
 * edición, el detalle del movimiento y las tablas.
 */
export function transferPairs(transactions: Tx[]): Map<number, number> {
  const pairs = new Map<number, number>();
  const legs = transactions.filter(isTransfer);

  /* 1. Parejas explícitas por `transferId`. */
  const byTransferId = new Map<number, Tx[]>();
  for (const tx of legs) {
    if (typeof tx.transferId !== "number") continue;
    const bucket = byTransferId.get(tx.transferId) ?? [];
    bucket.push(tx);
    byTransferId.set(tx.transferId, bucket);
  }
  for (const bucket of byTransferId.values()) {
    if (bucket.length < 2) continue;
    /* Dentro de un mismo traspaso lo normal son dos patas opuestas; si por lo
       que sea hubiera más, se emparejan por importe opuesto y cuenta distinta. */
    const rest = [...bucket].sort((a, b) => a.id - b.id);
    for (const out of rest.filter((t) => t.amount < 0)) {
      if (pairs.has(out.id)) continue;
      const partner = rest.find(
        (t) => !pairs.has(t.id) && t.id !== out.id && t.accountId !== out.accountId && sameAmount(t.amount, out.amount),
      );
      if (partner) {
        pairs.set(out.id, partner.id);
        pairs.set(partner.id, out.id);
      }
    }
    for (const inn of rest.filter((t) => t.amount > 0)) {
      if (pairs.has(inn.id)) continue;
      const partner = rest.find(
        (t) => !pairs.has(t.id) && t.id !== inn.id && t.accountId !== inn.accountId && sameAmount(t.amount, inn.amount),
      );
      if (partner) {
        pairs.set(inn.id, partner.id);
        pairs.set(partner.id, inn.id);
      }
    }
  }

  /* 2. Lo que no trae `transferId`: se empareja por día e importe, en orden de
        creación y sin reutilizar pareja. */
  const byDay = new Map<string, Tx[]>();
  for (const tx of legs) {
    if (pairs.has(tx.id) || typeof tx.transferId === "number") continue;
    const key = `${tx.date}|${Math.abs(tx.amount).toFixed(2)}`;
    const bucket = byDay.get(key) ?? [];
    bucket.push(tx);
    byDay.set(key, bucket);
  }
  for (const bucket of byDay.values()) {
    const outs = bucket.filter((t) => t.amount < 0).sort((a, b) => a.id - b.id);
    const ins = bucket.filter((t) => t.amount > 0).sort((a, b) => a.id - b.id);
    for (const out of outs) {
      const partner = ins.find((t) => !pairs.has(t.id) && t.accountId !== out.accountId);
      if (!partner) continue;
      pairs.set(out.id, partner.id);
      pairs.set(partner.id, out.id);
    }
  }

  return pairs;
}

/** Id de la pata contraria de un traspaso (o `undefined` si no tiene). */
export function pairOf(tx: Tx, transactions: Tx[]): number | undefined {
  if (!isTransfer(tx)) return undefined;
  return transferPairs(transactions).get(tx.id);
}

/**
 * Apuntes que forman el traspaso de `tx`: él mismo y, si la tiene, su pareja.
 *
 * Se usa tanto para borrar como para revertir el dinero, así que lo que se
 * quita de la lista y lo que se devuelve a los saldos es siempre lo mismo.
 */
export function transferLegs(tx: Tx, transactions: Tx[]): Tx[] {
  if (!isTransfer(tx)) return [tx];
  const pairs = transferPairs(transactions);
  const partnerId = pairs.get(tx.id);
  if (partnerId === undefined) return [tx];
  const partner = transactions.find((t) => t.id === partnerId);
  return partner ? [tx, partner] : [tx];
}

/**
 * Siguiente `transferId` libre, para que las dos patas de un traspaso nuevo
 * nazcan con el mismo identificador.
 */
export function nextTransferId(transactions: Tx[]): number {
  return (
    transactions.reduce((max, t) => (typeof t.transferId === "number" && t.transferId > max ? t.transferId : max), 0) + 1
  );
}
