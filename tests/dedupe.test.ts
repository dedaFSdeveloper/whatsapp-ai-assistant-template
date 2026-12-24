import { describe, expect, it } from "vitest";
import { MessageDeduper, RedisMessageDeduper, type RedisSetNx } from "../src/core/dedupe.js";

describe("MessageDeduper", () => {
  it("accepts an id once and rejects retries", () => {
    const deduper = new MessageDeduper(60_000);
    expect(deduper.isFirstSeen("wamid.1")).toBe(true);
    expect(deduper.isFirstSeen("wamid.1")).toBe(false);
    expect(deduper.isFirstSeen("wamid.2")).toBe(true);
  });

  it("forgets ids after the TTL", () => {
    let now = 0;
    const deduper = new MessageDeduper(1_000, () => now);
    expect(deduper.isFirstSeen("wamid.1")).toBe(true);
    now = 999;
    expect(deduper.isFirstSeen("wamid.1")).toBe(false);
    now = 1_000;
    expect(deduper.isFirstSeen("wamid.1")).toBe(true);
  });

  it("evicts expired entries and caps memory", () => {
    let now = 0;
    const deduper = new MessageDeduper(10, () => now, 3);
    ["a", "b", "c", "d"].forEach((id) => deduper.isFirstSeen(id));
    expect(deduper.size).toBe(3);
    now = 100;
    deduper.isFirstSeen("e");
    expect(deduper.size).toBe(1);
  });
});

/** Stand-in for a Redis server shared by several replicas: honours NX and records the TTL. */
class FakeRedis implements RedisSetNx {
  readonly keys = new Map<string, number>();
  async set(key: string, _value: string, _mode: "EX", seconds: number, _condition: "NX") {
    if (this.keys.has(key)) return null;
    this.keys.set(key, seconds);
    return "OK";
  }
}

describe("RedisMessageDeduper", () => {
  it("lets only one replica process a message, even when deliveries race", async () => {
    const redis = new FakeRedis();
    const replicas = [new RedisMessageDeduper(redis, 60), new RedisMessageDeduper(redis, 60)];
    const results = await Promise.all(replicas.map((replica) => replica.isFirstSeen("wamid.1")));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await replicas[1]!.isFirstSeen("wamid.2")).toBe(true);
  });

  it("stores ids under the prefix with the configured TTL", async () => {
    const redis = new FakeRedis();
    await new RedisMessageDeduper(redis, 120).isFirstSeen("wamid.1");
    expect([...redis.keys]).toEqual([["wa-assistant:seen:wamid.1", 120]]);
  });
});
