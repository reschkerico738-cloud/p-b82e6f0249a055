/** Durable Object: stark konsistenter Fehlversuch-Zähler pro IP (KV wäre eventually consistent). */
import { DurableObject } from "cloudflare:workers";

const WINDOW_MS = 15 * 60 * 1000;

interface Rec {
  n: number;
  until: number;
}

export class UnlockLimiter extends DurableObject {
  async check(max: number): Promise<number> {
    const rec = await this.ctx.storage.get<Rec>("rec");
    if (!rec) return 0;
    const left = rec.until - Date.now();
    if (left <= 0) {
      await this.ctx.storage.deleteAll();
      return 0;
    }
    return rec.n >= max ? Math.ceil(left / 1000) : 0;
  }

  async fail(): Promise<void> {
    let rec = await this.ctx.storage.get<Rec>("rec");
    if (!rec || rec.until <= Date.now()) rec = { n: 0, until: Date.now() + WINDOW_MS };
    rec.n += 1;
    await this.ctx.storage.put("rec", rec);
  }

  async clear(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
