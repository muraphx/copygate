// Deterministic 384-dimensional local vector embedder with optional HuggingFace E5 support.
// Zero network calls and zero API keys required by default.

export const EMBEDDING_DIM = 384;

function stripDiacritics(input: string): string {
  return input.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function fnv1a32(str: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function addHashedFeature(vec: Float32Array, feature: string, weight: number): void {
  const h1 = fnv1a32(feature, 0x811c9dc5);
  const h2 = fnv1a32(feature, 0x9e3779b1);
  const idx = h1 % EMBEDDING_DIM;
  const sign = (h2 & 1) === 0 ? 1 : -1;
  vec[idx] = (vec[idx] ?? 0) + sign * weight;
}

/**
 * Computes a deterministic L2-normalized 384-dim embedding using signed feature hashing
 * across word unigrams, word bigrams, and character trigrams (supports both en-US and pt-BR).
 */
export function computeDeterministicEmbedding(text: string): Float32Array {
  const vec = new Float32Array(EMBEDDING_DIM);
  const normalized = stripDiacritics(text.toLowerCase())
    .replace(/[^a-z0-9\s_-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    vec[0] = 1;
    return vec;
  }

  const words = normalized.split(" ").filter((w) => w.length >= 2);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    addHashedFeature(vec, `w:${w}`, 2.0);
    if (i + 1 < words.length) {
      addHashedFeature(vec, `bi:${w}_${words[i + 1]!}`, 1.4);
    }
    if (w.length >= 4) {
      const padded = `^${w}$`;
      for (let j = 0; j <= padded.length - 3; j++) {
        addHashedFeature(vec, `tri:${padded.slice(j, j + 3)}`, 0.45);
      }
    }
  }

  // L2 normalize
  let normSq = 0;
  for (let i = 0; i < EMBEDDING_DIM; i++) {
    const v = vec[i]!;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (norm > 0 && Number.isFinite(norm)) {
    for (let i = 0; i < EMBEDDING_DIM; i++) {
      vec[i] = vec[i]! / norm;
    }
  } else {
    vec[0] = 1;
  }

  return vec;
}

type PipelineFn = (
  input: string,
  options: { pooling: string; normalize: boolean },
) => Promise<{ data: Float32Array | number[] }>;

let hfPipelinePromise: Promise<PipelineFn | null> | null = null;

async function getOptionalHfPipeline(): Promise<PipelineFn | null> {
  if (process.env.COPYGATE_EMBEDDER !== "hf") return null;
  if (!hfPipelinePromise) {
    hfPipelinePromise = (async () => {
      try {
        const modName = "@huggingface/transformers";
        const mod = (await import(modName)) as {
          pipeline?: (task: string, model: string, opts?: Record<string, unknown>) => Promise<PipelineFn>;
        };
        if (!mod.pipeline) return null;
        return await mod.pipeline("feature-extraction", "Xenova/multilingual-e5-small", {
          dtype: "q8",
        });
      } catch {
        return null;
      }
    })();
  }
  return hfPipelinePromise;
}

export async function embedPassage(text: string): Promise<Float32Array> {
  const hf = await getOptionalHfPipeline();
  if (hf) {
    const out = await hf(`passage: ${text}`, { pooling: "mean", normalize: true });
    const arr = out.data instanceof Float32Array ? out.data : Float32Array.from(out.data);
    if (arr.length === EMBEDDING_DIM) return arr;
  }
  return computeDeterministicEmbedding(text);
}

export async function embedQuery(text: string): Promise<Float32Array> {
  const hf = await getOptionalHfPipeline();
  if (hf) {
    const out = await hf(`query: ${text}`, { pooling: "mean", normalize: true });
    const arr = out.data instanceof Float32Array ? out.data : Float32Array.from(out.data);
    if (arr.length === EMBEDDING_DIM) return arr;
  }
  return computeDeterministicEmbedding(text);
}

export function getEmbedderName(): string {
  return process.env.COPYGATE_EMBEDDER === "hf"
    ? "Xenova/multilingual-e5-small"
    : "copygate-deterministic-hash-384d-v1";
}
