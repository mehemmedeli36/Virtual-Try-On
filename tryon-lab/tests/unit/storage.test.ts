import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalStorage, MemoryStorage, isValidKey, type Storage } from "@/lib/storage/storage";

describe("isValidKey", () => {
  it.each([
    ["0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f.jpg", true],
    ["0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f.jpeg", true],
    ["../etc/passwd", false],
    ["0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f.jpg/../../x", false],
    ["0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f", false],
    ["0B9C2C8E-6D2F-4C9A-9A3E-1F2B3C4D5E6F.jpg", false],
    ["abc.jpg", false],
    ["", false],
    ["0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f.toolong", false],
  ])("%j → %s", (key, expected) => {
    expect(isValidKey(key)).toBe(expected);
  });
});

function storageContract(name: string, make: () => Promise<{ storage: Storage; cleanup: () => Promise<void> }>) {
  describe(`${name} (Storage contract)`, () => {
    let storage: Storage;
    let cleanup: () => Promise<void>;

    beforeEach(async () => {
      ({ storage, cleanup } = await make());
    });
    afterEach(async () => cleanup());

    it("saves and reads back the same bytes", async () => {
      const data = Buffer.from([1, 2, 3, 4, 5]);
      const key = await storage.save(data, "jpg");
      expect((await storage.read(key)).equals(data)).toBe(true);
    });

    it("returns valid, unique keys", async () => {
      const keys = await Promise.all(Array.from({ length: 20 }, () => storage.save(Buffer.from("x"), "jpg")));
      expect(new Set(keys).size).toBe(20);
      for (const k of keys) expect(isValidKey(k)).toBe(true);
    });

    it.each([
      ["jpg", ".jpg"],
      [".PNG", ".png"],
      ["webp", ".webp"],
    ])("normalizes extension %j", async (ext, suffix) => {
      const key = await storage.save(Buffer.from("x"), ext);
      expect(key.endsWith(suffix)).toBe(true);
    });

    it.each(["", "../x", "a/b", "toolongext", "j p g"])("rejects bad extension %j", async (ext) => {
      await expect(storage.save(Buffer.from("x"), ext)).rejects.toThrow(/extension/);
    });

    it("exists() is true after save and false after remove", async () => {
      const key = await storage.save(Buffer.from("x"), "jpg");
      expect(await storage.exists(key)).toBe(true);
      await storage.remove(key);
      expect(await storage.exists(key)).toBe(false);
    });

    it("exists() is false for an invalid key instead of throwing", async () => {
      expect(await storage.exists("../../etc/passwd")).toBe(false);
    });

    it("read() of a missing key rejects", async () => {
      await expect(storage.read("0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f.jpg")).rejects.toThrow();
    });

    it("read() of a path-traversal key rejects", async () => {
      await expect(storage.read("../package.json")).rejects.toThrow(/Invalid storage key/);
    });

    it("remove() of a missing key does not throw", async () => {
      await expect(storage.remove("0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f.jpg")).resolves.toBeUndefined();
    });

    it("stores a copy, not a reference", async () => {
      const data = Buffer.from([9, 9, 9]);
      const key = await storage.save(data, "jpg");
      data[0] = 0;
      expect((await storage.read(key))[0]).toBe(9);
    });

    it("handles a 2 MB file", async () => {
      const big = Buffer.alloc(2 * 1024 * 1024, 7);
      const key = await storage.save(big, "jpg");
      expect((await storage.read(key)).length).toBe(big.length);
    });
  });
}

storageContract("MemoryStorage", async () => ({ storage: new MemoryStorage(), cleanup: async () => {} }));

storageContract("LocalStorage", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tryon-storage-"));
  return { storage: new LocalStorage(dir), cleanup: () => rm(dir, { recursive: true, force: true }) };
});

describe("LocalStorage specifics", () => {
  it("creates the folder on first save", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tryon-storage-"));
    const dir = path.join(root, "nested", "uploads");
    const storage = new LocalStorage(dir);
    const key = await storage.save(Buffer.from("x"), "jpg");
    expect(await readdir(dir)).toEqual([key]);
    await rm(root, { recursive: true, force: true });
  });
});

describe("MemoryStorage specifics", () => {
  it("tracks size", async () => {
    const s = new MemoryStorage();
    expect(s.size).toBe(0);
    const k = await s.save(Buffer.from("x"), "jpg");
    expect(s.size).toBe(1);
    await s.remove(k);
    expect(s.size).toBe(0);
  });
});
