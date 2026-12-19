import fs from 'node:fs/promises';
import path from 'node:path';
import type { AnalysisReport } from '../src/types/purebowl.ts';

const PROJECT_ROOT = path.resolve(process.cwd());
const RAW_DATA_DIR = process.env.PUREBOWL_DATA_DIR
  ? path.resolve(PROJECT_ROOT, process.env.PUREBOWL_DATA_DIR)
  : path.resolve(PROJECT_ROOT, 'data');

// Ensure data directory remains safely inside the project root unless explicitly absolute /tmp
const SAFE_DATA_DIR =
  RAW_DATA_DIR.startsWith(PROJECT_ROOT + path.sep) || RAW_DATA_DIR === path.resolve('/tmp/purebowl-data')
    ? RAW_DATA_DIR
    : path.resolve(PROJECT_ROOT, 'data');

const DB_FILE = path.resolve(SAFE_DATA_DIR, 'purebowl-db.json');

interface StoreSchema {
  reports: AnalysisReport[];
  updatedAt: string;
}

let writeQueue: Promise<void> = Promise.resolve();

async function ensureStoreFile(): Promise<void> {
  if (!DB_FILE.startsWith(SAFE_DATA_DIR + path.sep)) {
    throw new Error('Invalid storage path configuration.');
  }
  await fs.mkdir(SAFE_DATA_DIR, { recursive: true });
  try {
    await fs.access(DB_FILE);
  } catch {
    const initial: StoreSchema = {
      reports: [],
      updatedAt: new Date().toISOString(),
    };
    await fs.writeFile(DB_FILE, JSON.stringify(initial, null, 2), 'utf8');
  }
}

async function readStore(): Promise<StoreSchema> {
  await ensureStoreFile();
  try {
    const raw = await fs.readFile(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreSchema>;
    if (!Array.isArray(parsed.reports)) {
      return { reports: [], updatedAt: new Date().toISOString() };
    }
    return {
      reports: parsed.reports,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch (err) {
    console.error('Failed to read store file, reinitializing:', err);
    return { reports: [], updatedAt: new Date().toISOString() };
  }
}

function writeStoreAtomic(data: StoreSchema): Promise<void> {
  writeQueue = writeQueue.then(async () => {
    await ensureStoreFile();
    const tmpFile = path.resolve(SAFE_DATA_DIR, `purebowl-db.${process.pid}.${Date.now()}.tmp`);
    if (!tmpFile.startsWith(SAFE_DATA_DIR + path.sep)) {
      throw new Error('Unsafe temporary storage path.');
    }
    await fs.writeFile(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmpFile, DB_FILE);
  });
  return writeQueue;
}

function safeTimestamp(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

export async function listReports(): Promise<AnalysisReport[]> {
  const store = await readStore();
  return [...store.reports].sort(
    (a, b) => safeTimestamp(b.createdAt) - safeTimestamp(a.createdAt)
  );
}

export async function saveReport(report: AnalysisReport): Promise<AnalysisReport> {
  const store = await readStore();
  const sanitizedId = report.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  const record: AnalysisReport = {
    ...report,
    id: sanitizedId || `rpt_${Date.now()}`,
    createdAt: report.createdAt || new Date().toISOString(),
    isFavorite: Boolean(report.isFavorite),
  };

  const existingIndex = store.reports.findIndex((r) => r.id === record.id);
  if (existingIndex >= 0) {
    store.reports[existingIndex] = record;
  } else {
    store.reports.unshift(record);
  }

  // Keep storage bounded to 250 recent reports to prevent unbounded disk growth
  if (store.reports.length > 250) {
    store.reports = store.reports.slice(0, 250);
  }
  store.updatedAt = new Date().toISOString();
  await writeStoreAtomic(store);
  return record;
}

export async function updateFavorite(id: string, isFavorite: boolean): Promise<AnalysisReport | null> {
  const store = await readStore();
  const target = store.reports.find((r) => r.id === id);
  if (!target) return null;
  target.isFavorite = isFavorite;
  store.updatedAt = new Date().toISOString();
  await writeStoreAtomic(store);
  return target;
}

export async function deleteReport(id: string): Promise<boolean> {
  const store = await readStore();
  const before = store.reports.length;
  store.reports = store.reports.filter((r) => r.id !== id);
  if (store.reports.length === before) return false;
  store.updatedAt = new Date().toISOString();
  await writeStoreAtomic(store);
  return true;
}
