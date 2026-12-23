import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export interface Storage {
  /** Saves bytes and returns an opaque key. */
  save(buffer: Buffer, extension: string): Promise<string>;
  read(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  remove(key: string): Promise<void>;
}

const KEY_PATTERN = /^[a-f0-9-]{36}\.[a-z0-9]{1,5}$/;

export function isValidKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

function assertKey(key: string): void {
  if (!isValidKey(key)) throw new Error(`Invalid storage key: ${key}`);
}

function normalizeExtension(extension: string): string {
  const ext = extension.replace(/^\./, "").toLowerCase();
  if (!/^[a-z0-9]{1,5}$/.test(ext)) throw new Error(`Invalid file extension: ${extension}`);
  return ext;
}

/** Stores files in a local folder. Keys are random UUIDs, so user input never becomes a path. */
export class LocalStorage implements Storage {
  constructor(private readonly dir: string) {}

  private pathFor(key: string): string {
    assertKey(key);
    return path.join(this.dir, key);
  }

  async save(buffer: Buffer, extension: string): Promise<string> {
    const key = `${randomUUID()}.${normalizeExtension(extension)}`;
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.pathFor(key), buffer);
    return key;
  }

  async read(key: string): Promise<Buffer> {
    return fs.readFile(this.pathFor(key));
  }

  async exists(key: string): Promise<boolean> {
    if (!isValidKey(key)) return false;
    try {
      await fs.access(this.pathFor(key));
      return true;
    } catch {
      return false;
    }
  }

  async remove(key: string): Promise<void> {
    await fs.rm(this.pathFor(key), { force: true });
  }
}

/** In-memory storage for tests and for running without a disk. */
export class MemoryStorage implements Storage {
  private readonly files = new Map<string, Buffer>();

  async save(buffer: Buffer, extension: string): Promise<string> {
    const key = `${randomUUID()}.${normalizeExtension(extension)}`;
    this.files.set(key, Buffer.from(buffer));
    return key;
  }

  async read(key: string): Promise<Buffer> {
    assertKey(key);
    const file = this.files.get(key);
    if (!file) throw Object.assign(new Error(`File not found: ${key}`), { code: "ENOENT" });
    return Buffer.from(file);
  }

  async exists(key: string): Promise<boolean> {
    return this.files.has(key);
  }

  async remove(key: string): Promise<void> {
    this.files.delete(key);
  }

  get size(): number {
    return this.files.size;
  }
}
