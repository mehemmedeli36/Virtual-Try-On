/**
 * Runs the same Repository contract against a real MongoDB.
 * Skipped unless TEST_MONGODB_URI is set, e.g.:
 *   TEST_MONGODB_URI=mongodb://localhost:27017 npm test
 * Each test run uses a fresh database that is dropped afterwards.
 */
import mongoose from "mongoose";
import { afterAll, describe } from "vitest";
import { MongoRepository } from "@/lib/repo/mongo";
import { repositoryContract } from "../repo-contract";

const uri = process.env.TEST_MONGODB_URI;

if (uri) {
  const connections: mongoose.Connection[] = [];

  repositoryContract("MongoRepository", async () => {
    const dbName = `tryon_lab_test_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const conn = await mongoose.createConnection(uri, { dbName }).asPromise();
    connections.push(conn);
    return new MongoRepository(conn);
  });

  afterAll(async () => {
    for (const c of connections) {
      await c.dropDatabase().catch(() => {});
      await c.close();
    }
  });
} else {
  describe.skip("MongoRepository (set TEST_MONGODB_URI to run)", () => {});
}
