// Reusable Round-Robin API Key Pool with Automatic Fallback Rotation

export class RoundRobinKeyPool {
  private keys: string[];
  private currentIndex = 0;

  constructor(rawKeys: string | undefined) {
    this.keys = (rawKeys || '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
  }

  public hasKeys(): boolean {
    return this.keys.length > 0;
  }

  public size(): number {
    return this.keys.length;
  }

  public getNextKey(): string {
    if (this.keys.length === 0) return '';
    const key = this.keys[this.currentIndex];
    this.currentIndex = (this.currentIndex + 1) % this.keys.length;
    return key;
  }

  /**
   * Executes an async operation with round-robin key rotation.
   * Retries with the next key in the pool if the current key fails or returns null.
   */
  public async executeWithFallback<T>(
    operation: (apiKey: string, attempt: number) => Promise<T | null>,
    maxAttempts?: number
  ): Promise<T | null> {
    if (this.keys.length === 0) return null;

    const limit = maxAttempts ? Math.min(maxAttempts, this.keys.length) : this.keys.length;
    for (let attempt = 0; attempt < limit; attempt++) {
      const key = this.getNextKey();
      if (!key) continue;
      try {
        const result = await operation(key, attempt);
        if (result !== null) {
          return result;
        }
      } catch (err) {
        console.warn(`Key rotation attempt ${attempt + 1}/${limit} failed:`, err);
      }
    }
    return null;
  }
}

// Note: Provider API keys are managed server-side in backend/server.mjs.
// Client-side code routes privileged AI requests through aiProxyClient.ts.
