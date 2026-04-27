import { createHash } from "node:crypto";

import type { EmbeddingVector } from "@andromeda/shared/memory/types";

export interface EmbeddingProvider {
  readonly id: string;
  embed(texts: readonly string[]): Promise<readonly EmbeddingVector[]>;
}

const DEFAULT_LOCAL_DIMENSIONS = 384;
const LOCAL_MODEL_ID = "local-deterministic-sha256-v1";

/**
 * Deterministic, offline placeholder embedding provider.
 *
 * Hashes input text into a fixed-dimension vector by repeatedly SHA-256
 * hashing a `(seed || text)` payload across enough rounds to fill the vector.
 * Each byte is mapped to the range `[-1, 1]`, then the vector is L2
 * normalized so cosine similarity behaves as expected. This is NOT a semantic
 * embedding — identical strings collide, similar strings do not. Production
 * swap-in is `text-embedding-3-small` (Round 4).
 */
export class LocalDeterministicEmbeddingProvider implements EmbeddingProvider {
  public readonly id: string = "local-deterministic-embeddings";
  public readonly model: string = LOCAL_MODEL_ID;
  public readonly dimensions: number;

  public constructor(dimensions: number = DEFAULT_LOCAL_DIMENSIONS) {
    if (!Number.isInteger(dimensions) || dimensions <= 0) {
      throw new Error(
        `LocalDeterministicEmbeddingProvider: dimensions must be a positive integer, got ${dimensions}`
      );
    }
    this.dimensions = dimensions;
  }

  public async embed(texts: readonly string[]): Promise<readonly EmbeddingVector[]> {
    const out: EmbeddingVector[] = [];
    for (const text of texts) {
      try {
        out.push(this.embedOne(text));
      } catch (error) {
        // Surface offline/hash failures with full traceback per backend logging
        // rule. This provider does not retry — production OpenAI provider will.
        console.error(
          "LocalDeterministicEmbeddingProvider.embed failed for input",
          { textLength: text.length },
          error instanceof Error ? error.stack ?? error.message : error
        );
        throw error;
      }
    }
    return out;
  }

  private embedOne(text: string): EmbeddingVector {
    const bytes = this.hashToBytes(text, this.dimensions);
    const raw = new Array<number>(this.dimensions);
    for (let i = 0; i < this.dimensions; i += 1) {
      // Map [0, 255] -> [-1, 1].
      const byte = bytes[i] ?? 0;
      raw[i] = (byte / 127.5) - 1;
    }
    const norm = Math.hypot(...raw);
    const values = norm === 0
      ? raw
      : raw.map((value) => value / norm);

    const id = this.deriveId(text);
    return {
      id,
      model: this.model,
      dimensions: this.dimensions,
      values,
      // Without a node binding we emit the embedding id as the source so the
      // vector is self-referential. Callers wiring a real `MemoryNode` should
      // create the EmbeddingVector directly via the helper below.
      sourceNodeId: id
    };
  }

  /**
   * Build an `EmbeddingVector` keyed to a specific source node. This is the
   * canonical entry point once `MemoryGraph` is wired in.
   */
  public async embedForNode(
    text: string,
    sourceNodeId: string
  ): Promise<EmbeddingVector> {
    const [base] = await this.embed([text]);
    if (!base) {
      throw new Error("LocalDeterministicEmbeddingProvider: empty embed result");
    }
    return {
      id: this.deriveId(`${sourceNodeId}::${text}`),
      model: base.model,
      dimensions: base.dimensions,
      values: base.values,
      sourceNodeId
    };
  }

  private hashToBytes(text: string, byteLength: number): Uint8Array {
    const out = new Uint8Array(byteLength);
    let written = 0;
    let round = 0;
    while (written < byteLength) {
      const hash = createHash("sha256");
      hash.update(`${this.model}|${round}|${text}`, "utf8");
      const digest = hash.digest();
      const take = Math.min(digest.length, byteLength - written);
      out.set(digest.subarray(0, take), written);
      written += take;
      round += 1;
    }
    return out;
  }

  private deriveId(text: string): string {
    const hash = createHash("sha256");
    hash.update(`${this.model}|${text}`, "utf8");
    return `emb_${hash.digest("hex").slice(0, 32)}`;
  }
}

/**
 * Backwards-compatible alias. `index.ts` (out of scope this round) re-exports
 * `LocalEmbeddingProvider`; keep the name pointing at the deterministic
 * implementation so callers don't break.
 */
export const LocalEmbeddingProvider = LocalDeterministicEmbeddingProvider;
export type LocalEmbeddingProvider = LocalDeterministicEmbeddingProvider;

/**
 * Stubbed OpenAI provider. Round 4 will fill in `text-embedding-3-small` via
 * the OpenAI SDK with retry + offline detection. The shape mirrors the
 * production swap (returns `null` on offline failure inside the wrapping
 * caller; throws here so unintentional usage is loud).
 */
export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  public readonly id: string = "openai-embeddings";

  public async embed(_texts: readonly string[]): Promise<readonly EmbeddingVector[]> {
    // Round 4 will:
    //   - read the API key from secret storage
    //   - call the embeddings endpoint with batched input
    //   - retry on 429/5xx with exponential backoff
    //   - return null (caller-side) when the network is unreachable
    throw new Error(
      "OpenAIEmbeddingProvider.embed not implemented: pending Round 4 SDK wiring"
    );
  }
}
