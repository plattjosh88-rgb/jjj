import { JSONFilePreset } from "lowdb/node";
import path from "path";
import type { CapitalSettings, ExecutionLogEntry, UserSubscription } from "./types.js";

interface DbSchema {
  capitalSettings: CapitalSettings;
  executionLogs: Array<ExecutionLogEntry & { id: number; createdAt: string }>;
  userSubscriptions: UserSubscription[];
  _logIdCounter: number;
}

const DB_PATH = path.join(process.cwd(), "hydra.json");

const defaultData: DbSchema = {
  capitalSettings: {
    maxFlashLoanAmount: "50000",
    slippageTolerance: "0.50",
    minProfitThreshold: "10",
    bribePercent: "30",
  },
  executionLogs: [],
  userSubscriptions: [],
  _logIdCounter: 0,
};

let _dbSync: Awaited<ReturnType<typeof JSONFilePreset<DbSchema>>> | null = null;

export async function initDb(): Promise<void> {
  _dbSync = await JSONFilePreset<DbSchema>(DB_PATH, defaultData);
  if (!_dbSync.data.capitalSettings) _dbSync.data.capitalSettings = defaultData.capitalSettings;
  if (!_dbSync.data.capitalSettings.bribePercent) _dbSync.data.capitalSettings.bribePercent = "30";
  if (!_dbSync.data.executionLogs) _dbSync.data.executionLogs = [];
  if (!_dbSync.data.userSubscriptions) _dbSync.data.userSubscriptions = [];
  if (_dbSync.data._logIdCounter === undefined) _dbSync.data._logIdCounter = 0;
  await _dbSync.write();
}

function requireDb() {
  if (!_dbSync) throw new Error("Database not initialized. Call initDb() first.");
  return _dbSync;
}

export function getCapitalSettings(): CapitalSettings {
  return { ...requireDb().data.capitalSettings };
}

export function upsertCapitalSettings(settings: CapitalSettings): void {
  const db = requireDb();
  db.data.capitalSettings = { ...settings };
  db.write();
}

export function insertExecutionLog(log: Omit<ExecutionLogEntry, "id" | "createdAt">): void {
  const db = requireDb();
  db.data._logIdCounter = (db.data._logIdCounter || 0) + 1;
  const entry = {
    ...log,
    id: db.data._logIdCounter,
    txHash: log.txHash ? String(log.txHash).slice(0, 128) : null,
    opportunityId: log.opportunityId ? String(log.opportunityId).slice(0, 250) : null,
    market: log.market ? String(log.market).slice(0, 250) : null,
    source: log.source ? String(log.source).slice(0, 32) : null,
    spreadPct: log.spreadPct != null ? String(log.spreadPct).slice(0, 16) : null,
    estimatedProfit: log.estimatedProfit != null ? String(log.estimatedProfit).slice(0, 32) : null,
    createdAt: new Date().toISOString(),
  };
  db.data.executionLogs.push(entry as any);
  if (db.data.executionLogs.length > 500) {
    db.data.executionLogs = db.data.executionLogs.slice(-500);
  }
  db.write();
}

export function getExecutionLogs(limit = 200): ExecutionLogEntry[] {
  return requireDb().data.executionLogs.slice(-limit) as ExecutionLogEntry[];
}

export function clearExecutionLogs(): void {
  const db = requireDb();
  db.data.executionLogs = [];
  db.write();
}

export function getUserSubscription(chatId: number): UserSubscription | undefined {
  return requireDb().data.userSubscriptions.find((s) => s.chatId === chatId);
}

export function upsertUserSubscription(sub: Partial<UserSubscription> & { chatId: number }): void {
  const db = requireDb();
  const idx = db.data.userSubscriptions.findIndex((s) => s.chatId === sub.chatId);
  const now = new Date().toISOString();
  if (idx >= 0) {
    db.data.userSubscriptions[idx] = { ...db.data.userSubscriptions[idx], ...sub, updatedAt: now };
  } else {
    db.data.userSubscriptions.push({ status: "none", createdAt: now, updatedAt: now, ...sub } as UserSubscription);
  }
  db.write();
}

export function setUserTrialStarted(chatId: number): void {
  const db = requireDb();
  const idx = db.data.userSubscriptions.findIndex((s) => s.chatId === chatId);
  if (idx >= 0) {
    db.data.userSubscriptions[idx].trialStartedAt = new Date().toISOString();
    db.data.userSubscriptions[idx].updatedAt = new Date().toISOString();
    db.write();
  }
}

export function getAllSubscriptions(): UserSubscription[] {
  return [...requireDb().data.userSubscriptions];
}
