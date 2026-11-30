"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ACCOUNTS,
  CATEGORIES,
  HOLDINGS,
  TRANSACTIONS,
  type Account,
  type Category,
  type Holding,
  type HoldingCategory,
  type NavId,
  type Operation,
  type Subcategory,
  type Tx,
} from "@/lib/mock";
import { defaultPeriod, setTodayReference } from "@/lib/series";
import { nextTransferId, removeTransaction, transferLegs } from "@/lib/ledger";
import { cashOf, cashOperation, migrateInvestmentCash, migrateOpeningBalance, recalcPreview, recalcPreviews, missingExpenseOperations, operationCashDelta, operationConcept, operationSign, pendingPurchaseExpenses, syncInvestmentCash } from "@/lib/cash";
import { formatEUR, formatSigned } from "@/lib/format";
import { shortDate, stablePrice, todayIso, withPrice } from "@/lib/market";
import { demoteCategory as demoteInTree, moveItem, moveSubcategory as moveSubInTree, promoteSubcategory as promoteInTree, remapTransaction } from "@/lib/category-tree";
import type { ArchetypeDef, DesignConfig, DonutKey } from "@/lib/themes";
import { getArchetype } from "@/lib/themes";

/* ------------------------------------------------------------------
   Rutas y popups de la app simulada
------------------------------------------------------------------ */

export interface Route {
  page: NavId;
  accountId?: number;
  productId?: number;
  categoryId?: number;
}

export type ModalKind =
  | { kind: "tx"; accountId?: number; categoryId?: number; amount?: number }
  | { kind: "transfer" }
  | { kind: "account" }
  | { kind: "product"; accountId?: number }
  | { kind: "operation"; productId: number }
  | { kind: "category"; parentId?: number }
  | { kind: "categoryTx"; categoryId: number; subcategoryId?: number }
  | { kind: "editAccount"; accountId: number }
  | { kind: "editCategory"; categoryId: number }
  | { kind: "editSubcategory"; categoryId: number; subcategoryId: number }
  | { kind: "editProduct"; productId: number }
  | { kind: "txDetail"; txId: number }
  | { kind: "editTx"; txId: number }
  | { kind: "editOperation"; productId: number; opId: number }
  | { kind: "accountDetail"; accountId: number }
  | { kind: "paletteEditor"; key?: string }
  | { kind: "search" }
  | { kind: "amountSearch"; amount?: number }
  | { kind: "exportCsv" }
  | { kind: "notifications" }
  | { kind: "confirmClear" }
  | { kind: "confirmPurchases"; accountId: number }
  | { kind: "organizeCategories"; categoryId?: number };

const DEFAULT_SOURCES: Record<string, boolean> = { "Yahoo Finance": true, CoinGecko: true, "Alpha Vantage": false, Morningstar: true };

export type NewHolding = Omit<Holding, "id" | "spark" | "prices" | "operations" | "change1d" | "contrib" | "countries" | "top" | "sectors" | "nickname" | "category"> & { country?: string; nickname?: string; category?: HoldingCategory };

export interface WorkspaceSnapshot {
  accounts: Account[];
  categories: Category[];
  holdings: Holding[];
  transactions: Tx[];
}

export type SaveState = "idle" | "saving" | "saved" | "error";

interface PreviewState {
  saveState: SaveState;
  lastSavedAt: string | null;
  route: Route;
  go: (r: Route) => void;
  back: () => void;
  modal: ModalKind | null;
  openModal: (m: ModalKind) => void;
  closeModal: () => void;
  closeAllModals: () => void;
  period: string;
  setPeriod: (p: string) => void;
  toast: string | null;
  flash: (msg: string) => void;

  accounts: Account[];
  categories: Category[];
  holdings: Holding[];
  transactions: Tx[];
  sources: Record<string, boolean>;
  toggleSource: (name: string) => void;
  /** Actualiza precios: estables por día y, si hay red, con datos de mercado reales. */
  refreshPrices: () => Promise<void>;

  addTransaction: (tx: Omit<Tx, "id">) => void;
  addTransfer: (from: number, to: number, amount: number, date: string, concept: string) => void;
  addAccount: (a: Omit<Account, "id" | "history" | "initialBalance">) => void;
  addHolding: (h: NewHolding) => void;
  addOperation: (productId: number, op: Omit<Operation, "id">) => void;
  addCategory: (c: Omit<Category, "id" | "subcategories">, subs: string[]) => void;
  /** Mueve una categoría en la lista (direction -1 arriba, +1 abajo). */
  reorderCategory: (id: number, direction: -1 | 1) => void;
  /** Mueve una subcategoría dentro de su categoría. */
  reorderSubcategory: (categoryId: number, subId: number, direction: -1 | 1) => void;
  /** Convierte una subcategoría en categoría propia (sus movimientos la siguen). */
  promoteSubcategory: (categoryId: number, subId: number) => void;
  /** Convierte una categoría en subcategoría de otra (sus movimientos se mueven con ella). */
  demoteCategory: (categoryId: number, targetCategoryId: number) => void;
  /** Cambia una subcategoría de categoría padre. */
  moveSubcategory: (categoryId: number, subId: number, targetCategoryId: number) => void;
  addSubcategory: (parentId: number, name: string, extra?: { icon?: string; colorIdx?: import("@/lib/colors").ColorRef }) => void;
  updateTransaction: (id: number, tx: Omit<Tx, "id">) => void;
  updateTransfer: (txId: number, v: { from: number; to: number; amount: number; date: string; concept: string }) => void;
  updateAccount: (id: number, patch: Partial<Account>) => void;
  updateCategory: (id: number, patch: Partial<Category>) => void;
  updateSubcategory: (categoryId: number, subId: number, patch: Partial<Subcategory>) => void;
  updateHolding: (id: number, patch: Partial<Holding>) => void;
  updateOperation: (productId: number, opId: number, op: Omit<Operation, "id">) => void;
  deleteOperation: (productId: number, opId: number) => void;
  /**
   * Deshacer por cuenta: últimas acciones que han tocado esa cuenta (borrados
   * y altas), de la más reciente a la más antigua. Sólo incluye las que se
   * pueden deshacer mientras sus datos sigan como los dejó.
   */
  undoHistory: (accountId: number) => UndoEntry[];
  /** Deshace la última acción pendiente de esa cuenta. */
  undoLast: (accountId: number) => boolean;
  /**
   * Recalcula los saldos desde los movimientos (sin borrar ni cambiar ninguno).
   * Es la forma de arreglar una cuenta que se quedó descuadrada —por ejemplo,
   * tras borrar traspasos con una versión anterior— sin perder los cambios
   * hechos desde la última copia. Se puede deshacer.
   */
  recalcAccount: (accountId: number, opening?: number) => boolean;
  /** Recalcula todas las cuentas de una vez. Devuelve cuántas ha corregido. */
  recalcAllAccounts: () => number;
  /**
   * Elimina un producto de una cuenta de inversión junto con sus operaciones y
   * los movimientos de compra que generó. Deja los saldos como estaban antes de
   * esas compras.
   */
  deleteHolding: (id: number) => boolean;
  /**
   * Rellena los gastos que faltan de un producto: crea el movimiento de compra
   * en la cuenta vinculada para cada operación que aún no lo tiene (típico tras
   * importar los datos de otra app, que trae las operaciones pero no los gastos).
   * Devuelve cuántos movimientos ha creado.
   */
  syncProductExpenses: (productId: number) => number;
  /**
   * Anota como gasto del efectivo de una cuenta de inversión **cada compra de
   * sus productos que aún no lo esté**, con la fecha de la compra y el importe
   * que costó ese día (participaciones × precio + comisiones), no el valor
   * actual. Devuelve cuántos movimientos ha creado.
   */
  loadPurchaseExpenses: (accountId: number) => number;
  deleteTransaction: (id: number) => void;
  /** Borra la cuenta y sus movimientos; los productos deben moverse antes. */
  deleteAccount: (id: number) => boolean;
  /** Archiva o recupera una cuenta conservando todos sus datos. */
  setAccountArchived: (id: number, archived: boolean) => void;
  clearTransactions: () => void;
  resetData: () => void;
  exportData: () => string;
  importData: (json: string) => boolean;
}

/**
 * Una acción deshacible de una cuenta.
 *
 * Guarda una foto de lo que había **antes** en las cuentas afectadas (sus
 * movimientos, sus productos y sus saldos). Deshacer es volver a poner esa
 * foto, así que es exacto por construcción: no hay que recalcular signos,
 * emparejar traspasos ni adivinar qué se borró. Al deshacer se restaura sólo
 * lo de esas cuentas; el resto queda como está.
 */
export interface UndoEntry {
  id: number;
  /** Cuenta desde la que se deshace (la que el usuario está mirando). */
  accountId: number;
  /** Todas las cuentas que tocó la acción (un traspaso toca dos). */
  accountIds: number[];
  /** Qué se hizo, en pasado: «2 traspasos eliminados». */
  label: string;
  createdAt: number;
  /** Movimientos de esas cuentas antes de la acción. */
  txs: Tx[];
  /** Productos de esas cuentas antes de la acción. */
  holdings: Holding[];
  /** Saldos de las cuentas corrientes afectadas antes de la acción. */
  balances: { accountId: number; balance: number }[];
}

const UNDO_LIMIT = 25;

/**
 * Dinero invertido de un producto según sus operaciones: compras y aportaciones
 * suman su coste (participaciones × precio + comisiones) y las ventas lo bajan
 * en su coste medio.
 */
function roundInvested(ops: Operation[]): number {
  let invested = 0;
  for (const op of ops) {
    const cost = Math.abs(op.units * op.price) + Math.abs(op.fees);
    if (op.type === "venta") invested -= cost;
    else invested += cost;
  }
  return Math.round(Math.max(invested, 0) * 100) / 100;
}

/** Primera entrada del historial que afecta a esa cuenta. */
const undoHistoyFirst = (log: UndoEntry[], accountId: number): UndoEntry | undefined =>
  log.find((e) => e.accountIds.includes(accountId));

const Ctx = createContext<PreviewState | null>(null);

const sortTx = (list: Tx[]) => [...list].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));

/** Última fecha con movimientos; ancla la ventana temporal de periodos y gráficas. */
function anchorDate(data: WorkspaceSnapshot | null | undefined): string | null {
  if (!data?.transactions?.length) return null;
  let max = "";
  for (const tx of data.transactions) if (tx.date > max) max = tx.date;
  return max || null;
}

export function PreviewDataProvider({ children, initialRoute, initialModal, initialData, persist = false }: { children: ReactNode; initialRoute?: Route; initialModal?: ModalKind; initialData?: WorkspaceSnapshot | null; persist?: boolean }) {
  /* La ventana temporal se ancla antes de renderizar los hijos para que el HTML
     del servidor y el del cliente usen la misma fecha de referencia. */
  const anchor = useMemo(() => anchorDate(initialData), [initialData]);
  setTodayReference(anchor);

  const [route, setRoute] = useState<Route>(initialRoute ?? { page: "panel" });
  const [history, setHistory] = useState<Route[]>([]);
  const [stack, setStack] = useState<ModalKind[]>(initialModal ? [initialModal] : []);
  /* Por defecto, el mes actual (en la ventana del último dato disponible). */
  const [period, setPeriod] = useState<string>(() => defaultPeriod());
  const [toast, setToast] = useState<string | null>(null);
  /* Historial de deshacer, por cuenta. */
  const [undoLog, setUndoLog] = useState<UndoEntry[]>([]);
  const undoSeq = useRef(0);

  /* El efectivo de una cuenta de inversión es un valor derivado: dinero
     inicial + suma de sus movimientos. Al cargar se fija el punto de partida
     (`cashOpening`) de las cuentas antiguas en 0: todo su dinero ya está en los
     movimientos, así que las compras que ya tenían anotadas restan de verdad. */
  const seedAccounts = initialData?.accounts?.length ? initialData.accounts : ACCOUNTS;
  const seedHoldings = initialData?.holdings?.length ? initialData.holdings : HOLDINGS;
  const seedTransactions = initialData?.transactions ? initialData.transactions : TRANSACTIONS;
  const trimmed = useMemo(() => {
    const investment = migrateInvestmentCash(seedAccounts, seedHoldings, seedTransactions);
    /* Y el dinero inicial de las corrientes que se guardó igual al saldo actual. */
    const opening = migrateOpeningBalance(investment.accounts, seedTransactions);
    return { ...investment, accounts: opening.accounts };
  }, [seedAccounts, seedHoldings, seedTransactions]);
  const [rawAccounts, setAccounts] = useState<Account[]>(trimmed.accounts);
  const [categories, setCategories] = useState<Category[]>(initialData?.categories?.length ? initialData.categories : CATEGORIES);
  const [holdings, setHoldings] = useState<Holding[]>(trimmed.holdings);
  const [transactions, setTransactions] = useState<Tx[]>(seedTransactions);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [sources, setSources] = useState<Record<string, boolean>>(DEFAULT_SOURCES);

  /* El efectivo de una cuenta de inversión es dinero inicial + sus movimientos.
     Se deriva aquí, en un único sitio, para que no pueda quedar desfasado:
     cualquier movimiento (un traspaso, una compra, un gasto anotado) ya lo mueve
     sin tocar la cuenta a mano. */
  const accounts = useMemo(
    () => syncInvestmentCash(rawAccounts, holdings, transactions),
    [rawAccounts, holdings, transactions],
  );

  const hydrated = useRef(false);
  useEffect(() => {
    if (!persist) return;
    if (!hydrated.current) {
      hydrated.current = true;
      return;
    }
    setSaveState("idle");
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSaveState("saving");
      try {
        const response = await fetch("/api/data", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data: { accounts, categories, holdings, transactions } }),
        });
        if (!response.ok) throw new Error("save failed");
        if (!cancelled) {
          const payload = (await response.json()) as { updatedAt?: string };
          setLastSavedAt(payload.updatedAt ?? new Date().toISOString());
          setSaveState("saved");
        }
      } catch {
        if (!cancelled) setSaveState("error");
      }
    }, 900);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [accounts, categories, holdings, transactions, persist]);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2400);
  }, []);

  const go = useCallback(
    (r: Route) => {
      setStack([]);
      setHistory((h) => [...h.slice(-12), route]);
      setRoute(r);
    },
    [route],
  );

  const back = useCallback(() => {
    setStack([]);
    const prev = history[history.length - 1];
    setHistory(history.slice(0, -1));
    setRoute(prev ?? { page: route.page });
  }, [history, route.page]);

  const openModal = useCallback((m: ModalKind) => setStack((s) => [...s, m]), []);
  const closeModal = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  const closeAllModals = useCallback(() => setStack([]), []);

  /**
   * Ajusta el saldo de una cuenta **corriente** al registrar, mover o quitar el
   * movimiento de una operación (`amount` con signo).
   *
   * En las cuentas de inversión no se toca nada: su efectivo es el dinero
   * inicial más la suma de sus movimientos, así que al crear el movimiento ya
   * queda descontado (ver `syncInvestmentCash`).
   */
  const settlePurchase = useCallback((accountId: number, amount: number) => {
    setAccounts((list) =>
      list.map((a) =>
        a.id === accountId && a.kind === "corriente"
          ? { ...a, balance: Math.round((a.balance + amount) * 100) / 100 }
          : a,
      ),
    );
  }, []);

  /**
   * Apunta una acción en el historial de deshacer de una cuenta.
   *
   * Cada entrada es una foto de lo que hizo (los apuntes, sus operaciones y los
   * saldos de antes), así que deshacerla es volver a poner esa foto: exacto y
   * sin recálculos de signos.
   */
  const pushUndo = useCallback((entry: Omit<UndoEntry, "id" | "createdAt">) => {
    undoSeq.current += 1;
    const record: UndoEntry = { ...entry, id: undoSeq.current, createdAt: Date.now() };
    setUndoLog((list) => [record, ...list].slice(0, UNDO_LIMIT * 4));
  }, []);

  /**
   * Foto de «antes» de las cuentas que va a tocar una acción. Se llama siempre
   * justo antes de cambiarlas; con ella se puede deshacer sin ambigüedad.
   */
  const captureUndo = useCallback(
    (accountIds: number[], label: string, from = accountIds[0]) => ({
      accountId: from,
      accountIds,
      label,
      txs: transactions.filter((t) => accountIds.includes(t.accountId)),
      holdings: holdings.filter((h) => accountIds.includes(h.accountId)),
      balances: accounts
        .filter((a) => accountIds.includes(a.id))
        .map((a) => ({ accountId: a.id, balance: a.balance })),
    }),
    [transactions, holdings, accounts],
  );

  const addTransaction = useCallback(
    (tx: Omit<Tx, "id">) => {
      pushUndo(
        captureUndo(
          [tx.accountId],
          `${tx.amount >= 0 ? "Ingreso" : "Gasto"} «${tx.concept}» de ${formatEUR(Math.abs(tx.amount))}`,
        ),
      );
      setTransactions((list) => sortTx([{ ...tx, id: Math.max(0, ...list.map((t) => t.id)) + 1 }, ...list]));
      settlePurchase(tx.accountId, tx.amount);
      flash(tx.amount >= 0 ? "Ingreso registrado" : "Gasto registrado");
    },
    [settlePurchase, flash, pushUndo, captureUndo],
  );

  const addTransfer = useCallback(
    (from: number, to: number, amount: number, date: string, concept: string) => {
      const fromName = accounts.find((a) => a.id === from)?.name ?? "";
      const toName = accounts.find((a) => a.id === to)?.name ?? "";
      setTransactions((list) => {
        const id = Math.max(0, ...list.map((t) => t.id)) + 1;
        /* Las dos patas nacen con el mismo `transferId`: aunque mañana haya otro
           traspaso igual el mismo día, cada una sabe cuál es su pareja. */
        const transferId = nextTransferId(list);
        return sortTx([
          { id, date, concept: `${concept} → ${toName}`, categoryId: 0, subcategoryId: 0, accountId: from, amount: -amount, transferId },
          { id: id + 1, date, concept: `${concept} ← ${fromName}`, categoryId: 0, subcategoryId: 0, accountId: to, amount, transferId },
          ...list,
        ]);
      });
      /* En las cuentas de inversión el traspaso ya mueve la caja al crearse el
         movimiento; en las corrientes hay que mover el saldo. */
      settlePurchase(from, -amount);
      settlePurchase(to, amount);
      pushUndo(
        captureUndo(
          [from, to],
          `Traspaso de ${formatEUR(amount)} a ${accounts.find((a) => a.id === to)?.name ?? "otra cuenta"}`,
          from,
        ),
      );
      flash("Traspaso registrado");
    },
    [accounts, settlePurchase, flash, pushUndo, captureUndo],
  );

  const addAccount = useCallback(
    (a: Omit<Account, "id" | "history" | "initialBalance">) => {
      setAccounts((list) => {
        const id = Math.max(0, ...list.map((x) => x.id)) + 1;
        return [...list, { ...a, id, initialBalance: a.balance, history: Array.from({ length: 12 }, () => a.balance) }];
      });
      flash("Cuenta creada");
    },
    [flash],
  );

  /** Efecto de una operación sobre participaciones, coste y aportaciones mensuales (sign = +1 aplicar, -1 revertir) */
  const withOp = (h: Holding, op: Omit<Operation, "id">, sign: 1 | -1): Holding => {
    const isBuy = op.type === "compra" || op.type === "aportacion";
    const isSell = op.type === "venta";
    const avg = h.units > 0 ? h.invested / h.units : 0;
    const cash = op.units * op.price + op.fees;
    const monthsAgo = (2026 - Number(op.date.slice(0, 4))) * 12 + (2 - Number(op.date.slice(5, 7)));
    const idx = 23 - monthsAgo;
    const contrib = [...(h.contrib ?? Array(24).fill(0))];
    if (isBuy && idx >= 0 && idx < 24) contrib[idx] = Math.max(0, contrib[idx] + sign * cash);
    return {
      ...h,
      contrib,
      units: Math.max(0, h.units + (isBuy ? sign * op.units : isSell ? -sign * op.units : 0)),
      invested: Math.max(0, h.invested + (isBuy ? sign * cash : isSell ? -sign * op.units * avg : 0)),
    };
  };

  /* ------------------------------------------------------------------
     Operaciones de productos → movimiento de gasto/ingreso «Inversiones»

     El movimiento se registra en la cuenta del producto para que aparezca en
     su lista de movimientos y mueve el **efectivo** de la cuenta:
     las compras y aportaciones lo bajan; las ventas y los dividendos lo suben.
     En las cuentas de inversión el valor de la cuenta es efectivo + productos,
     así que comprar no cambia el total: cambia el reparto.
  ------------------------------------------------------------------ */

  /** Categoría «Inversiones» (se crea la primera vez, con su subcategoría). */
  const investmentCategory = useCallback((): { categoryId: number; subcategoryId: number } => {
    const existing = categories.find((c) => /^inversi/i.test(c.name.trim()));
    if (existing) {
      const sub =
        existing.subcategories.find((s) => /financier/i.test(s.name)) ??
        existing.subcategories.find((s) => /compra/i.test(s.name)) ??
        existing.subcategories[0];
      return { categoryId: existing.id, subcategoryId: sub?.id ?? 0 };
    }
    const id = Math.max(0, ...categories.map((c) => c.id)) + 1;
    const subId = id * 100 + 1;
    setCategories((list) => [
      ...list,
      {
        id,
        name: "Inversiones",
        icon: "chart",
        colorIdx: 5,
        kind: "gasto",
        subcategories: [{ id: subId, name: "Compras de productos", icon: "chart" }],
      },
    ]);
    return { categoryId: id, subcategoryId: subId };
  }, [categories]);

  /** Alta del movimiento (gasto o ingreso) asociado a una operación del producto. */
  const pushPurchaseMovement = useCallback(
    (product: Holding, operation: Omit<Operation, "id">, operationId: number) => {
      const { categoryId, subcategoryId } = investmentCategory();
      const amount = operationCashDelta(operation);
      setTransactions((list) => {
        const id = Math.max(0, ...list.map((t) => t.id)) + 1;
        return sortTx([
          {
            id,
            date: operation.date,
            concept: operationConcept(operation, product.nickname || product.ticker),
            categoryId,
            subcategoryId,
            accountId: product.accountId,
            amount,
            note:
              operation.type === "dividendo"
                ? `${operation.price} € por dividendo`
                : `${operation.units} × ${operation.price} €${operation.fees ? ` ${operationSign(operation) < 0 ? "+" : "−"} ${operation.fees} € de comisiones` : ""}`,
            productId: product.id,
            operationId,
          },
          ...list,
        ]);
      });
      settlePurchase(product.accountId, amount);
    },
    [investmentCategory, settlePurchase],
  );

  /** Actualiza (o borra) el movimiento asociado a una operación ya existente. */
  const syncPurchaseMovement = useCallback(
    (product: Holding, operationId: number, operation: Omit<Operation, "id"> | null) => {
      const linked = transactions.find((t) => t.productId === product.id && t.operationId === operationId);
      if (!linked) {
        /* La operación no tenía movimiento (importada sin gasto): se crea si mueve dinero. */
        if (operation) pushPurchaseMovement(product, operation, operationId);
        return;
      }
      const next = operation ? operationCashDelta(operation) : 0;
      /* Lo ya aplicado tiene signo contrario al importe del movimiento guardado. */
      settlePurchase(product.accountId, next + linked.amount);
      setTransactions((list) => {
        if (!operation) return list.filter((t) => t.id !== linked.id);
        return sortTx(
          list.map((t) =>
            t.id === linked.id
              ? {
                  ...t,
                  date: operation.date,
                  concept: operationConcept(operation, product.nickname || product.ticker),
                  amount: next,
                  note:
                    operation.type === "dividendo"
                      ? `${operation.price} € por dividendo`
                      : `${operation.units} × ${operation.price} €${operation.fees ? ` · ${operation.fees} € de comisiones` : ""}`,
                }
              : t,
          ),
        );
      });
    },
    [transactions, pushPurchaseMovement, settlePurchase],
  );

  const addHolding = useCallback(
    (h: NewHolding) => {
      /* Compra inicial del producto, con la fecha real del alta. */
      const firstOp: Operation = {
        id: 1,
        date: todayIso(),
        type: "compra",
        units: h.units,
        price: h.invested / Math.max(h.units, 1e-9),
        fees: 0,
      };
      setHoldings((list) => {
        const id = Math.max(0, ...list.map((x) => x.id)) + 1;
        const prices = Array.from({ length: 24 }, (_, i) => h.price * (0.92 + (i / 23) * 0.08));
        const { country, nickname, category, ...rest } = h;
        return [
          ...list,
          {
            ...rest,
            id,
            nickname: nickname?.trim() || rest.ticker,
            category: category ?? "Fondo indexado",
            top: [["Sin desglose", 100]] as [string, number][],
            sectors: [["Sin clasificar", 100]] as [string, number][],
            countries: [[country ?? "Sin clasificar", 100]] as [string, number][],
            contrib: [...Array(23).fill(0), h.invested] as number[],
            prices,
            spark: prices.filter((_, i) => i % 2 === 1),
            change1d: 0,
            operations: [firstOp],
          },
        ];
      });
      /* La compra inicial también sale del efectivo de la cuenta: se anota como
         gasto de «Inversiones» igual que cualquier compra posterior. */
      if (firstOp.units > 0) {
        const { categoryId, subcategoryId } = investmentCategory();
        const amount = operationCashDelta(firstOp);
        setTransactions((list) => {
          const id = Math.max(0, ...list.map((t) => t.id)) + 1;
          return sortTx([
            {
              id,
              date: firstOp.date,
              concept: operationConcept(firstOp, h.nickname?.trim() || h.ticker),
              categoryId,
              subcategoryId,
              accountId: h.accountId,
              amount,
              note: `${firstOp.units} × ${firstOp.price} €`,
            },
            ...list,
          ]);
        });
        settlePurchase(h.accountId, amount);
      }
      flash("Producto añadido a la cartera y compra anotada en Inversiones");
    },
    [investmentCategory, settlePurchase, flash],
  );

  const addOperation = useCallback(
    (productId: number, op: Omit<Operation, "id">) => {
      const product = holdings.find((h) => h.id === productId);
      const id = Math.max(0, ...(product?.operations.map((o) => o.id) ?? [0])) + 1;
      setHoldings((list) =>
        list.map((h) => {
          if (h.id !== productId) return h;
          return { ...withOp(h, op, 1), operations: [...h.operations, { ...op, id }] };
        }),
      );
      if (product && cashOperation(op)) pushPurchaseMovement(product, op, id);
      flash(
        op.type === "compra"
          ? "Compra registrada y anotada en Inversiones"
          : op.type === "venta"
            ? "Venta registrada · el dinero entra en el efectivo de la cuenta"
            : "Operación registrada",
      );
    },
    [holdings, pushPurchaseMovement, flash],
  );

  const updateOperation = useCallback(
    (productId: number, opId: number, op: Omit<Operation, "id">) => {
      setHoldings((list) =>
        list.map((h) => {
          if (h.id !== productId) return h;
          const old = h.operations.find((o) => o.id === opId);
          if (!old) return h;
          const next = withOp(withOp(h, old, -1), op, 1);
          return { ...next, operations: next.operations.map((o) => (o.id === opId ? { ...op, id: opId } : o)) };
        }),
      );
      const product = holdings.find((h) => h.id === productId);
      if (product) syncPurchaseMovement(product, opId, cashOperation(op) ? op : null);
      flash("Operación actualizada");
    },
    [holdings, syncPurchaseMovement, flash],
  );

  const deleteOperation = useCallback(
    (productId: number, opId: number) => {
      const target = holdings.find((h) => h.id === productId);
      if (target) {
        pushUndo(
          captureUndo(
            [target.accountId],
            `Operación eliminada de ${target.nickname || target.ticker}`,
            target.accountId,
          ),
        );
      }
      setHoldings((list) =>
        list.map((h) => {
          if (h.id !== productId) return h;
          const old = h.operations.find((o) => o.id === opId);
          if (!old) return h;
          return { ...withOp(h, old, -1), operations: h.operations.filter((o) => o.id !== opId) };
        }),
      );
      /* El movimiento de dinero de esa operación desaparece con ella y el
         efectivo vuelve a como estaba antes de la compra/venta: se revierte
         aplicando su importe con el signo cambiado. */
      const linked = transactions.find((t) => t.productId === productId && t.operationId === opId);
      if (linked) settlePurchase(linked.accountId, -linked.amount);
      setTransactions((list) => list.filter((t) => !(t.productId === productId && t.operationId === opId)));
      flash("Operación eliminada");
    },
    [holdings, transactions, settlePurchase, flash, pushUndo, captureUndo],
  );

  /**
   * Borra un producto de una cuenta de inversión.
   *
   * Se lleva por delante sus operaciones y los movimientos de dinero que
   * generaron (compras, ventas, dividendos) y devuelve el efectivo a como
   * estaba antes de esas operaciones, tanto en cuentas corrientes como de
   * inversión. El valor de los productos desaparece con el producto.
   */
  const deleteHolding = useCallback(
    (id: number) => {
      const product = holdings.find((h) => h.id === id);
      if (!product) return false;
      pushUndo(
        captureUndo(
          [product.accountId],
          `${product.nickname || product.ticker} eliminado`,
          product.accountId,
        ),
      );
      const purchases = transactions.filter((t) => t.productId === id);
      /* Devolver el dinero de cada movimiento generado por sus operaciones
         (revertir = importe con el signo cambiado). */
      for (const tx of purchases) settlePurchase(tx.accountId, -tx.amount);
      setHoldings((list) => list.filter((h) => h.id !== id));
      setTransactions((list) => list.filter((t) => t.productId !== id));
      setRoute((r) => (r.productId === id ? { page: r.page } : r));
      flash(`${product.nickname || product.ticker} eliminado · ${purchases.length} movimientos borrados`);
      return true;
    },
    [holdings, transactions, settlePurchase, flash, pushUndo, captureUndo],
  );

  /**
   * Crea los movimientos de dinero que faltan de un producto.
   *
   * Cada operación (compra, aportación, venta o dividendo) debería tener su
   * movimiento en la cuenta vinculada; al importar de otra app llegan las
   * operaciones pero no los movimientos. Este botón rellena solo los que
   * faltan, sin duplicar nada, y ajusta el efectivo con la misma regla que el
   * alta normal de una operación.
   */
  const syncProductExpenses = useCallback(
    (productId: number) => {
      const product = holdings.find((h) => h.id === productId);
      if (!product) return 0;
      const missing = missingExpenseOperations(product, transactions);
      if (!missing.length) {
        flash("Todas las operaciones de este producto ya están anotadas en la cuenta");
        return 0;
      }
      const { categoryId, subcategoryId } = investmentCategory();
      let delta = 0;
      const rows: Tx[] = missing.map((op) => {
        const amount = operationCashDelta(op);
        delta += amount;
        return {
          id: 0,
          date: op.date,
          concept: operationConcept(op, product.nickname || product.ticker),
          categoryId,
          subcategoryId,
          accountId: product.accountId,
          amount,
          note:
            op.type === "dividendo"
              ? `${op.price} € por dividendo`
              : `${op.units} × ${op.price} €${op.fees ? ` · ${op.fees} € de comisiones` : ""}`,
          productId,
          operationId: op.id,
        };
      });
      setTransactions((list) => {
        let id = Math.max(0, ...list.map((t) => t.id));
        return sortTx([...rows.map((row) => ({ ...row, id: ++id })), ...list]);
      });
      settlePurchase(product.accountId, Math.round(delta * 100) / 100);
      const buys = missing.filter((op) => operationSign(op) < 0).length;
      const sells = missing.length - buys;
      flash(
        `${missing.length} ${missing.length === 1 ? "movimiento anotado" : "movimientos anotados"} en la cuenta` +
          (buys && sells ? ` · ${buys} de compra y ${sells} de venta/dividendo` : ""),
      );
      return missing.length;
    },
    [holdings, transactions, investmentCategory, settlePurchase, flash],
  );

  /**
   * Pone al día el efectivo de una cuenta de inversión: recorre las compras de
   * todos sus productos y anota las que todavía no tienen su gasto.
   *
   * - La fecha es la de la compra y el importe, lo que costó entonces
   *   (`purchaseCost`), no lo que vale hoy.
   * - No duplica nada: cada movimiento se enlaza con su operación
   *   (`productId` + `operationId`) y las ya anotadas se saltan. Así el botón
   *   se puede pulsar tantas veces como haga falta.
   */
  const loadPurchaseExpenses = useCallback(
    (accountId: number) => {
      const account = accounts.find((a) => a.id === accountId);
      if (!account || account.kind !== "inversion") return 0;
      const pending = pendingPurchaseExpenses(accountId, holdings, transactions);
      if (!pending.length) {
        flash("Este efectivo ya tiene anotadas todas las compras de sus productos");
        return 0;
      }
      const { categoryId, subcategoryId } = investmentCategory();
      const rows: Omit<Tx, "id">[] = pending.map(({ holding, op, cost }) => ({
        date: op.date,
        concept: operationConcept(op, holding.nickname || holding.ticker),
        categoryId,
        subcategoryId,
        accountId,
        amount: -cost,
        note: `${op.units} × ${op.price} €${op.fees ? ` · ${op.fees} € de comisiones` : ""} · lo que costó ese día`,
        productId: holding.id,
        operationId: op.id,
      }));
      setTransactions((list) => {
        let id = Math.max(0, ...list.map((t) => t.id));
        return sortTx([...rows.map((row) => ({ ...row, id: ++id })), ...list]);
      });
      const total = rows.reduce((sum, r) => sum + r.amount, 0);
      flash(
        `${rows.length} ${rows.length === 1 ? "compra anotada" : "compras anotadas"} en el efectivo · ${formatEUR(Math.abs(total))}`,
      );
      return rows.length;
    },
    [accounts, holdings, transactions, investmentCategory, flash],
  );

  const addCategory = useCallback(
    (c: Omit<Category, "id" | "subcategories">, subs: string[]) => {
      setCategories((list) => {
        const id = Math.max(0, ...list.map((x) => x.id)) + 1;
        return [...list, { ...c, id, subcategories: subs.filter(Boolean).map((name, i) => ({ id: id * 10 + i + 1, name })) }];
      });
      flash("Categoría creada");
    },
    [flash],
  );

  const addSubcategory = useCallback(
    (parentId: number, name: string, extra?: { icon?: string; colorIdx?: import("@/lib/colors").ColorRef }) => {
      setCategories((list) =>
        list.map((c) => {
          if (c.id !== parentId) return c;
          const nextId = Math.max(c.id * 10, ...c.subcategories.map((s) => s.id)) + 1;
          return {
            ...c,
            subcategories: [...c.subcategories, { id: nextId, name, icon: extra?.icon ?? "tag", colorIdx: extra?.colorIdx }],
          };
        }),
      );
      flash("Subcategoría añadida");
    },
    [flash],
  );

  const updateTransaction = useCallback(
    (id: number, next: Omit<Tx, "id">) => {
      const old = transactions.find((t) => t.id === id);
      if (!old || old.categoryId === 0) return;
      setTransactions((list) => sortTx(list.map((t) => (t.id === id ? { ...next, id, operationId: old.operationId, productId: old.productId } : t))));
      if (!old.operationId) {
        /* El importe sale de la cuenta anterior y entra en la nueva. En las
           cuentas de inversión basta con el cambio de movimientos. */
        if (old.accountId !== next.accountId) {
          settlePurchase(old.accountId, -old.amount);
          settlePurchase(next.accountId, next.amount);
        } else {
          settlePurchase(next.accountId, next.amount - old.amount);
        }
      }
      flash("Movimiento actualizado");
    },
    [transactions, settlePurchase, flash],
  );

  const updateTransfer = useCallback(
    (txId: number, v: { from: number; to: number; amount: number; date: string; concept: string }) => {
      const leg = transactions.find((t) => t.id === txId);
      if (!leg || leg.categoryId !== 0) return;
      /* Las dos patas, con la misma regla que usa el borrado. */
      const legs = transferLegs(leg, transactions);
      setTransactions((list) => {
        const rest = list.filter((t) => !legs.some((l) => l.id === t.id));
        const fromName = accounts.find((a) => a.id === v.from)?.name ?? "";
        const toName = accounts.find((a) => a.id === v.to)?.name ?? "";
        const id = Math.max(0, ...rest.map((t) => t.id)) + 1;
        /* Si el traspaso ya tenía identificador se conserva; si venía de una
           importación sin él, se le asigna uno nuevo a la pareja. */
        const transferId = leg.transferId ?? nextTransferId(rest);
        return sortTx([
          { id, date: v.date, concept: `${v.concept} → ${toName}`, categoryId: 0, subcategoryId: 0, accountId: v.from, amount: -v.amount, transferId },
          { id: id + 1, date: v.date, concept: `${v.concept} ← ${fromName}`, categoryId: 0, subcategoryId: 0, accountId: v.to, amount: v.amount, transferId },
          ...rest,
        ]);
      });
      /* Se revierte el traspaso anterior en las cuentas corrientes y se aplica
         el nuevo; en las de inversión ya lo hacen los movimientos. */
      setAccounts((list) => {
        const deltas = new Map<number, number>();
        const add = (id: number, value: number) => deltas.set(id, (deltas.get(id) ?? 0) + value);
        for (const l of legs) add(l.accountId, -l.amount);
        add(v.from, -v.amount);
        add(v.to, v.amount);
        return list.map((a) => {
          const delta = deltas.get(a.id) ?? 0;
          if (!delta || a.kind === "inversion") return a;
          return { ...a, balance: Math.round((a.balance + delta) * 100) / 100 };
        });
      });
      flash("Traspaso actualizado");
    },
    [transactions, accounts, flash],
  );

  const updateAccount = useCallback(
    (id: number, patch: Partial<Account>) => {
      setAccounts((list) => list.map((a) => (a.id === id ? { ...a, ...patch } : a)));
      flash("Cuenta actualizada");
    },
    [flash],
  );
  /* ---------------------- organización de categorías ---------------------- */

  const reorderCategory = useCallback(
    (id: number, direction: -1 | 1) => {
      setCategories((list) => {
        const index = list.findIndex((c) => c.id === id);
        return index < 0 ? list : moveItem(list, index, direction);
      });
      flash(direction < 0 ? "Categoría movida hacia arriba" : "Categoría movida hacia abajo");
    },
    [flash],
  );

  const reorderSubcategory = useCallback(
    (categoryId: number, subId: number, direction: -1 | 1) => {
      setCategories((list) =>
        list.map((c) => {
          if (c.id !== categoryId) return c;
          const index = c.subcategories.findIndex((s) => s.id === subId);
          return index < 0 ? c : { ...c, subcategories: moveItem(c.subcategories, index, direction) };
        }),
      );
      flash("Subcategoría reordenada");
    },
    [flash],
  );

  const promoteSubcategory = useCallback(
    (categoryId: number, subId: number) => {
      setCategories((list) => {
        const change = promoteInTree(list, categoryId, subId);
        if (change.remap) setTransactions((txs) => txs.map((t) => remapTransaction(t, change.remap)));
        return change.categories;
      });
      flash("Subcategoría convertida en categoría · sus movimientos la acompañan");
    },
    [flash],
  );

  const demoteCategory = useCallback(
    (categoryId: number, targetCategoryId: number) => {
      setCategories((list) => {
        const change = demoteInTree(list, categoryId, targetCategoryId);
        if (change.remap) setTransactions((txs) => txs.map((t) => remapTransaction(t, change.remap)));
        return change.categories;
      });
      flash("Categoría convertida en subcategoría · movimientos conservados");
    },
    [flash],
  );

  const moveSubcategory = useCallback(
    (categoryId: number, subId: number, targetCategoryId: number) => {
      setCategories((list) => moveSubInTree(list, categoryId, subId, targetCategoryId));
      flash("Subcategoría movida de categoría");
    },
    [flash],
  );

  const updateCategory = useCallback(
    (id: number, patch: Partial<Category>) => {
      setCategories((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)));
      flash("Categoría actualizada");
    },
    [flash],
  );
  const updateSubcategory = useCallback(
    (categoryId: number, subId: number, patch: Partial<Subcategory>) => {
      setCategories((list) =>
        list.map((c) => (c.id === categoryId ? { ...c, subcategories: c.subcategories.map((s) => (s.id === subId ? { ...s, ...patch } : s)) } : c)),
      );
      flash("Subcategoría actualizada");
    },
    [flash],
  );
  const updateHolding = useCallback(
    (id: number, patch: Partial<Holding>) => {
      /* Si el producto cambia de cuenta de inversión, se lleva su historia: los
         movimientos de compra/venta apuntan a la cuenta nueva y el efectivo que
         pagaron vuelve a la anterior. Así el patrimonio de las dos cuentas no
         cambia de suma, sólo de reparto. */
      const from = holdings.find((h) => h.id === id);
      const to = patch.accountId;
      if (from && typeof to === "number" && to !== from.accountId) {
        const delta = from.operations.reduce((sum, op) => sum + operationCashDelta(op), 0);
        if (delta) {
          settlePurchase(from.accountId, -delta);
          settlePurchase(to, delta);
        }
        setTransactions((list) => list.map((t) => (t.productId === id ? { ...t, accountId: to } : t)));
      }
      setHoldings((list) => list.map((h) => (h.id === id ? { ...h, ...patch } : h)));
      flash("Producto actualizado");
    },
    [holdings, settlePurchase, flash],
  );

  const deleteTransaction = useCallback(
    (id: number) => {
      const tx = transactions.find((t) => t.id === id);
      if (!tx) return;
      /* Foto de antes, para poder deshacer desde la cuenta. */
      const legs = transferLegs(tx, transactions);
      const touched = [...new Set(legs.map((l) => l.accountId))];
      pushUndo(
        captureUndo(
          touched,
          tx.categoryId === 0 && legs.length > 1
            ? `Traspaso de ${formatEUR(Math.abs(tx.amount))} eliminado`
            : `${tx.amount < 0 ? "Gasto" : "Ingreso"} «${tx.concept}» de ${formatEUR(Math.abs(tx.amount))} eliminado`,
          tx.accountId,
        ),
      );
      setTransactions((list) => list.filter((t) => t.id !== id));

      /* Un movimiento de compra se borra junto con su operación; el saldo se
         devuelve con la misma regla con la que se descontó. */
      if (typeof tx.operationId === "number" && typeof tx.productId === "number") {
        const productId = tx.productId;
        const operationId = tx.operationId;
        setHoldings((list) =>
          list.map((h) => {
            if (h.id !== productId) return h;
            const old = h.operations.find((o) => o.id === operationId);
            if (!old) return h;
            return { ...withOp(h, old, -1), operations: h.operations.filter((o) => o.id !== operationId) };
          }),
        );
        settlePurchase(tx.accountId, -tx.amount);
        flash("Movimiento y operación de compra eliminados");
        return;
      }

      /* Un traspaso son dos apuntes (salida y entrada): se borran siempre los
         dos, aunque la baja se pida desde una sola de las cuentas. */
      if (tx.categoryId === 0) {
        const next = removeTransaction(tx, transactions, accounts);
        setTransactions(next.transactions);
        /* Al borrar, el dinero vuelve a donde estaba: la pata que salió
           recupera lo transferido y la que entró lo pierde. Por eso se aplica
           el importe con el signo cambiado (revertir = -amount) y sólo a las
           patas que de verdad se han eliminado. */
        for (const leg of transferLegs(tx, transactions)) {
          settlePurchase(leg.accountId, -leg.amount);
        }
        flash(next.removed > 1 ? "Traspaso eliminado en las dos cuentas" : "Traspaso eliminado");
        return;
      }

      settlePurchase(tx.accountId, -tx.amount);
      flash("Movimiento eliminado");
    },
    [transactions, accounts, settlePurchase, flash, pushUndo, captureUndo],
  );

  const setAccountArchived = useCallback(
    (id: number, archived: boolean) => {
      setAccounts((list) => list.map((a) => (a.id === id ? { ...a, archived: archived || undefined } : a)));
      flash(archived ? "Cuenta archivada · sus movimientos siguen contando en las estadísticas" : "Cuenta recuperada");
    },
    [flash],
  );

  const deleteAccount = useCallback(
    (id: number) => {
      const products = holdings.filter((h) => h.accountId === id);
      if (products.length) {
        flash(`!Mueve antes los ${products.length} productos de esta cuenta`);
        return false;
      }
      const removed = transactions.filter((t) => t.accountId === id).length;
      setAccounts((list) => list.filter((a) => a.id !== id));
      setTransactions((list) => list.filter((t) => t.accountId !== id));
      setRoute((r) => (r.accountId === id ? { page: "cuentas" } : r));
      flash(`Cuenta eliminada junto con ${removed} movimientos`);
      return true;
    },
    [holdings, transactions, flash],
  );

  /**
   * Deshacer de una cuenta.
   *
   * `undoHistory` devuelve sólo las acciones que siguen siendo válidas: si
   * después de borrar un movimiento se ha tocado ese mismo apunte (por ejemplo,
   * se ha editado desde otra pantalla), la entrada se queda fuera en vez de
   * restaurar algo que ya no encaja.
   */
  const undoHistory = useCallback(
    (accountId: number) =>
      undoLog.filter((e) => e.accountIds.includes(accountId)).slice(0, UNDO_LIMIT),
    [undoLog],
  );

  const undoLast = useCallback(
    (accountId: number) => {
      const entry = undoHistoyFirst(undoLog, accountId);
      if (!entry) return false;
      const keep = transactions.filter((t) => !entry.accountIds.includes(t.accountId));
      setTransactions(sortTx([...entry.txs, ...keep]));
      setHoldings([...holdings.filter((h) => !entry.accountIds.includes(h.accountId)), ...entry.holdings]);
      setAccounts((list) =>
        list.map((a) => {
          const before = entry.balances.find((b) => b.accountId === a.id);
          return before ? { ...a, balance: before.balance } : a;
        }),
      );
      setUndoLog((list) => list.filter((e) => e.id !== entry.id));
      flash(`Deshecho: ${entry.label}`);
      return true;
    },
    [undoLog, transactions, holdings, flash],
  );

  /**
   * Pone los saldos de una cuenta como dicen sus movimientos: dinero inicial más
   * todo lo que ha entrado y salido. No toca ni un apunte.
   *
   * En las cuentas corrientes corrige `balance` (el descuadre típico: borrados
   * con el signo invertido). En las de inversión el efectivo ya se deriva solo,
   * así que lo que se recompone es el punto de partida del dinero invertido a
   * partir de sus operaciones.
   */
  const recalcAccount = useCallback(
    (accountId: number, opening?: number) => {
      const account = accounts.find((a) => a.id === accountId);
      if (!account) return false;
      const preview = recalcPreview(account, holdings, transactions, opening);
      pushUndo(captureUndo([accountId], `Saldos recalculados (${formatSigned(preview.delta)})`, accountId));

      if (preview.kind === "corriente") {
        /* Se guarda el saldo Y el dinero inicial con el que se ha recontado, para
           que el siguiente recálculo parta de lo mismo. */
        const opening = Math.round((preview.recalculated - preview.net) * 100) / 100;
        setAccounts((list) =>
          list.map((a) =>
            a.id === accountId ? { ...a, balance: preview.recalculated, initialBalance: opening } : a,
          ),
        );
      } else {
        /* El efectivo de una cuenta de inversión sale de `cashOpening` más sus
           movimientos, y el efectivo ya está bien. El dinero invertido se
           recompone con las operaciones de sus productos, para que la ganancia
           latente no arrastre un coste mal apuntado. */
        setHoldings((list) =>
          list.map((h) => {
            if (h.accountId !== accountId) return h;
            const ops = h.operations.filter((op) => op.type === "compra" || op.type === "aportacion" || op.type === "venta");
            if (!ops.length) return h;
            const invested = roundInvested(ops);
            return invested === h.invested ? h : { ...h, invested };
          }),
        );
      }
      flash(
        preview.delta === 0
          ? `${account.name}: las cuentas ya cuadraban`
          : `${account.name}: saldo corregido en ${formatSigned(preview.delta)}`,
      );
      return true;
    },
    [accounts, holdings, transactions, pushUndo, captureUndo, flash],
  );

  /**
   * Recalcula todas las cuentas en una sola pasada, con una única entrada en el
   * historial de deshacer. Devuelve cuántas han cambiado de saldo.
   */
  const recalcAllAccounts = useCallback(() => {
    const previews = recalcPreviews(accounts, holdings, transactions);
    const changed = previews.filter((p) => Math.abs(p.delta) > 0.004);
    if (!changed.length) {
      flash("Todos los saldos cuadran ya con sus movimientos");
      return 0;
    }
    pushUndo(
      captureUndo(
        changed.map((p) => p.accountId),
        `Saldos recalculados en ${changed.length} ${changed.length === 1 ? "cuenta" : "cuentas"}`,
        changed[0].accountId,
      ),
    );
    setAccounts((list) =>
      list.map((a) => {
        const preview = previews.find((p) => p.accountId === a.id && p.kind === "corriente");
        return preview && Math.abs(preview.delta) > 0.004 ? { ...a, balance: preview.recalculated } : a;
      }),
    );
    const inversionIds = new Set(changed.filter((p) => p.kind === "inversion").map((p) => p.accountId));
    if (inversionIds.size) {
      setHoldings((list) =>
        list.map((h) => {
          if (!inversionIds.has(h.accountId)) return h;
          const ops = h.operations.filter((op) => op.type === "compra" || op.type === "aportacion" || op.type === "venta");
          if (!ops.length) return h;
          const invested = roundInvested(ops);
          return invested === h.invested ? h : { ...h, invested };
        }),
      );
    }
    flash(
      `${changed.length} ${changed.length === 1 ? "cuenta corregida" : "cuentas corregidas"} · se puede deshacer`,
    );
    return changed.length;
  }, [accounts, holdings, transactions, pushUndo, captureUndo, flash]);

  const clearTransactions = useCallback(() => {
    setTransactions([]);
    setUndoLog([]);
    flash("Movimientos borrados · cuentas y productos conservados");
  }, [flash]);

  const resetData = useCallback(() => {
    const investment = migrateInvestmentCash(ACCOUNTS, HOLDINGS, TRANSACTIONS);
    const trimmed = { ...investment, accounts: migrateOpeningBalance(investment.accounts, TRANSACTIONS).accounts };
    setAccounts(trimmed.accounts);
    setCategories(CATEGORIES);
    setHoldings(trimmed.holdings);
    setTransactions(TRANSACTIONS);
    setSources(DEFAULT_SOURCES);
    /* El historial de deshacer apunta a datos que ya no existen. */
    setUndoLog([]);
    setRoute({ page: "ajustes" });
    setHistory([]);
    setStack([]);
    flash("Datos de ejemplo restaurados");
  }, [flash]);

  const exportData = useCallback(
    () => JSON.stringify({ app: "bilibank", version: 2, exportedAt: todayIso(), accounts, categories, holdings, transactions }, null, 2),
    [accounts, categories, holdings, transactions],
  );

  const importData = useCallback(
    (json: string) => {
      try {
        const d = JSON.parse(json) as Record<string, unknown>;
        if (!Array.isArray(d.accounts) || !Array.isArray(d.categories) || !Array.isArray(d.holdings) || !Array.isArray(d.transactions)) throw new Error("formato");
        const importedHoldings: Holding[] = (d.holdings as Holding[]).map((h) => ({
          ...h,
          contrib: Array.isArray(h.contrib) && h.contrib.length === 24 ? h.contrib : Array(24).fill(0),
          sectors: Array.isArray(h.sectors) && h.sectors.length ? h.sectors : [["Sin clasificar", 100]],
          top: Array.isArray(h.top) && h.top.length ? h.top : [["Sin desglose", 100]],
          countries: Array.isArray(h.countries) && h.countries.length ? h.countries : [["Sin clasificar", 100]],
        }));
        /* Copias antiguas: se separa el efectivo de las cuentas de inversión. */
        const trimmed = migrateInvestmentCash(d.accounts as Account[], importedHoldings, d.transactions as Tx[]);
        setAccounts(trimmed.accounts);
        setCategories(d.categories as Category[]);
        setHoldings(trimmed.holdings);
        setTransactions(sortTx(d.transactions as Tx[]));
        flash("Datos importados correctamente");
        return true;
      } catch {
        flash("!Archivo no válido: se esperaba una copia exportada desde esta pantalla");
        return false;
      }
    },
    [flash],
  );

  const toggleSource = useCallback((name: string) => setSources((s) => ({ ...s, [name]: !s[name] })), []);

  /**
   * Actualizar precios ya no es aleatorio acumulativo:
   *  1. Se aplica un precio determinista para el día de hoy (repetir el clic
   *     devuelve el mismo valor, porque se calcula desde `priceBase`).
   *  2. Se intenta traer precios reales de /api/prices; si llegan, sustituyen
   *     a los simulados. Si no hay red, se queda la simulación estable.
   */
  const refreshPrices = useCallback(async () => {
    const today = todayIso();
    const snapshot = holdings.map((h) => ({ id: h.id, ticker: h.ticker, isin: h.isin, base: h.priceBase ?? h.price }));

    setHoldings((list) => list.map((h) => withPrice(h, h.priceBase ?? h.price, stablePrice(h.priceBase ?? h.price, h.ticker, today), today)));
    flash(`Precios actualizados · ${shortDate(today)}`);

    if (!snapshot.length) return;
    try {
      const response = await fetch("/api/prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: snapshot }),
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw new Error("sin respuesta");
      const payload = (await response.json()) as { prices?: Record<string, number> };
      const live = Object.entries(payload.prices ?? {}).filter(([, price]) => typeof price === "number" && price > 0);
      if (!live.length) {
        flash("Las fuentes no tienen precios para estos productos: se mantiene la simulación");
        return;
      }
      const byId = new Map(live.map(([id, price]) => [Number(id), price]));
      setHoldings((list) => list.map((h) => {
        const price = byId.get(h.id);
        return price ? withPrice(h, h.priceBase ?? h.price, price, today) : h;
      }));
      flash(`Precios de mercado: ${live.length} de ${snapshot.length} productos`);
    } catch {
      flash("Sin conexión con las fuentes: se mantiene la simulación del día");
    }
  }, [holdings, flash]);

  const modal = stack.length ? stack[stack.length - 1] : null;

  const value = useMemo<PreviewState>(
    () => ({
      route, go, back, modal, openModal, closeModal, closeAllModals, period, setPeriod, toast, flash, saveState, lastSavedAt,
      accounts, categories, holdings, transactions, sources, toggleSource,
      addTransaction, addTransfer, addAccount, addHolding, addOperation, addCategory, addSubcategory, reorderCategory, reorderSubcategory, promoteSubcategory, demoteCategory, moveSubcategory,
      updateTransaction, updateTransfer, updateAccount, updateCategory, updateSubcategory, updateHolding, updateOperation, deleteOperation, deleteHolding, syncProductExpenses, loadPurchaseExpenses,
      deleteTransaction, deleteAccount, setAccountArchived, undoHistory, undoLast, recalcAccount, recalcAllAccounts, clearTransactions, resetData, exportData, importData, refreshPrices,
    }),
    [route, go, back, modal, openModal, closeModal, closeAllModals, period, toast, flash, saveState, lastSavedAt, accounts, categories, holdings, transactions, sources, toggleSource, addTransaction, addTransfer, addAccount, addHolding, addOperation, addCategory, addSubcategory, reorderCategory, reorderSubcategory, promoteSubcategory, demoteCategory, moveSubcategory, updateTransaction, updateTransfer, updateAccount, updateCategory, updateSubcategory, updateHolding, updateOperation, deleteOperation, deleteHolding, syncProductExpenses, loadPurchaseExpenses, deleteTransaction, deleteAccount, setAccountArchived, undoHistory, undoLast, recalcAccount, recalcAllAccounts, clearTransactions, resetData, exportData, importData, refreshPrices],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePreview(): PreviewState {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePreview fuera de PreviewDataProvider");
  return v;
}

/* ------------------------------------------------------------------
   Arquetipo + configuración activos
------------------------------------------------------------------ */

interface ArchCtx {
  cfg: DesignConfig;
  arch: ArchetypeDef;
  isMobile: boolean;
  patchConfig?: (p: Partial<DesignConfig>) => void;
}

const ArchContext = createContext<ArchCtx | null>(null);

export function ArchProvider({ cfg, patchConfig, isMobile, children }: { cfg: DesignConfig; patchConfig?: (p: Partial<DesignConfig>) => void; /** Anula el dispositivo guardado (la app cambia sola a móvil en pantallas estrechas) */ isMobile?: boolean; children: ReactNode }) {
  const value = useMemo<ArchCtx>(
    () => ({
      cfg,
      arch: { ...getArchetype(cfg.archetypeKey), chartStyle: cfg.chartStyleKey },
      isMobile: isMobile ?? cfg.device === "mobile",
      patchConfig,
    }),
    [cfg, patchConfig, isMobile],
  );
  return <ArchContext.Provider value={value}>{children}</ArchContext.Provider>;
}

export function useArch(): ArchCtx {
  const v = useContext(ArchContext);
  if (!v) throw new Error("useArch fuera de ArchProvider");
  return v;
}

/** Estilo de donut elegido por el usuario (por defecto, anillo clásico) */
export function useDonutStyle(): DonutKey {
  const v = useContext(ArchContext);
  return v?.cfg.donutKey ?? "ring";
}
