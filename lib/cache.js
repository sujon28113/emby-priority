/**
 * Emby Priority - Lightweight In-Memory LRU Cache with TTL
 * Stateless-safe performance accelerator; expired/missing entries query Emby directly.
 */

class SimpleLRUCache {
  /**
   * @param {number} [maxSize=1000] - Maximum number of items in the cache.
   * @param {number} [defaultTtlMs=300000] - Default TTL in milliseconds.
   */
  constructor(maxSize = 1000, defaultTtlMs = 5 * 60 * 1000) {
    this.maxSize = maxSize;
    this.defaultTtlMs = defaultTtlMs;
    this.cache = new Map();
  }

  get(key) {
    const entry = this.cache.get(key);
    if (!entry) return undefined;

    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return undefined;
    }

    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlMs) {
    const ttl = typeof ttlMs === "number" ? ttlMs : this.defaultTtlMs;
    const expiresAt = Date.now() + ttl;

    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxSize) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }

    this.cache.set(key, { value, expiresAt });
    return value;
  }

  delete(key) {
    return this.cache.delete(key);
  }

  clear() {
    this.cache.clear();
  }

  get size() {
    return this.cache.size;
  }
}

const itemLookupCache = new SimpleLRUCache(1000, 30 * 60 * 1000); // 30 min
const hierarchyCache  = new SimpleLRUCache(500,  15 * 60 * 1000); // 15 min
const streamCache     = new SimpleLRUCache(200,   2 * 60 * 1000); // 2 min
const serverInfoCache = new SimpleLRUCache(50,   15 * 60 * 1000); // 15 min
const userResolveCache = new SimpleLRUCache(50,  60 * 60 * 1000); // 1 hour

function clearAllCaches() {
  itemLookupCache.clear();
  hierarchyCache.clear();
  streamCache.clear();
  serverInfoCache.clear();
  userResolveCache.clear();
}

module.exports = {
  SimpleLRUCache,
  itemLookupCache,
  hierarchyCache,
  streamCache,
  serverInfoCache,
  userResolveCache,
  clearAllCaches
};
