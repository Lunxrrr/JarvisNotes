export type ProviderCooldownState = {
  failures: number;
  cooldownUntil: number;
  disabledReason?: string;
};

export interface CooldownStore {
  get(id: string): ProviderCooldownState;
  set(id: string, state: ProviderCooldownState): void;
  reset(id: string): void;
  syncFromRemote(ids: string[]): Promise<void>;
}

const KEY_PREFIX = 'jarvisnotes:cooldown:';

export class DistributedCooldownStore implements CooldownStore {
  private readonly local = new Map<string, ProviderCooldownState>();
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private lastSyncAt = 0;

  constructor(options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  }) {
    const env = options?.env ?? process.env;
    this.url = (env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
    this.token = (env.UPSTASH_REDIS_REST_TOKEN || '').trim();
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  get hasRemote(): boolean {
    return Boolean(this.url && this.token);
  }

  get(id: string): ProviderCooldownState {
    const existing = this.local.get(id);
    if (existing) return existing;
    const fresh: ProviderCooldownState = { failures: 0, cooldownUntil: 0 };
    this.local.set(id, fresh);
    return fresh;
  }

  set(id: string, state: ProviderCooldownState): void {
    this.local.set(id, state);
    if (!this.hasRemote) return;
    const ttlMs = Math.max(0, state.cooldownUntil - Date.now());
    if (ttlMs <= 500) return;

    const encodedKey = encodeURIComponent(`${KEY_PREFIX}${id}`);
    const payload = encodeURIComponent(JSON.stringify(state));
    void this.fetchImpl(`${this.url}/set/${encodedKey}/${payload}/PX/${ttlMs}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(700),
    }).catch(() => undefined);
  }

  reset(id: string): void {
    this.local.set(id, { failures: 0, cooldownUntil: 0 });
    if (!this.hasRemote) return;

    const encodedKey = encodeURIComponent(`${KEY_PREFIX}${id}`);
    void this.fetchImpl(`${this.url}/del/${encodedKey}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(700),
    }).catch(() => undefined);
  }

  async syncFromRemote(ids: string[]): Promise<void> {
    if (!this.hasRemote || ids.length === 0) return;
    const now = Date.now();
    // Throttle redundant MGET bursts across concurrent handlers inside the same isolate
    if (now - this.lastSyncAt < 800) return;
    this.lastSyncAt = now;

    try {
      const keys = ids.map((id) => encodeURIComponent(`${KEY_PREFIX}${id}`)).join('/');
      const res = await this.fetchImpl(`${this.url}/mget/${keys}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(700),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { result?: Array<string | null> };
      const values = Array.isArray(data?.result) ? data.result : [];
      for (let i = 0; i < ids.length; i++) {
        const raw = values[i];
        if (!raw || typeof raw !== 'string') continue;
        try {
          const parsed = JSON.parse(raw) as Partial<ProviderCooldownState>;
          if (typeof parsed.cooldownUntil === 'number' && parsed.cooldownUntil > now) {
            const current = this.get(ids[i]);
            if (parsed.cooldownUntil > current.cooldownUntil) {
              this.local.set(ids[i], {
                failures: typeof parsed.failures === 'number' ? parsed.failures : Math.max(1, current.failures),
                cooldownUntil: parsed.cooldownUntil,
                ...(parsed.disabledReason ? { disabledReason: parsed.disabledReason } : {}),
              });
            }
          }
        } catch {
          // Ignore malformed entry
        }
      }
    } catch {
      // Fail open so Redis latency/outages never block inference
    }
  }
}
