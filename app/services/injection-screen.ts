/**
 * @module injection-screen
 * On-device prompt-injection screening for agent-facing untrusted content
 * (mail bodies, web/API payloads, quotes). Uses Pinata's Llama-Doorman-22M
 * (DeBERTa-v2 sequence classifier, int8 ONNX, ~87 MB) via transformers.js.
 *
 * Runs wherever plaintext exists — in the browser after client-side mail
 * decryption (E2E privacy preserved: content never leaves the device) and in
 * Node for server-side orchestrators. Model is downloaded once from Hugging
 * Face and cached (Cache Storage in browser, filesystem in Node).
 *
 * Verdicts per the model card:
 *   score >= 0.85 → 'alert'   (0.5% false-alarm rate on validation)
 *   score < 0.20  → 'clean'   (stand-down zone — keyword false alarms cleared)
 *   otherwise     → 'review'
 *
 * Scoring: windows of ~256 tokens, max attack probability across windows.
 * Output: two logits, index 1 = attack probability (temperature pre-folded).
 */

export type InjectionVerdict = 'clean' | 'review' | 'alert' | 'unavailable';

export interface ScreenResult {
  verdict: InjectionVerdict;
  score: number; // max attack probability across windows, 0–1 (0 when unavailable)
  windowsScored: number;
  error?: string;
}

const MODEL_ID = 'PinataCloud/Llama-Doorman-22M';
const ALERT_THRESHOLD = 0.85;
const CLEAN_THRESHOLD = 0.2;
// ~256 tokens ≈ 1000 chars of English prose; overlap keeps injections whole
const WINDOW_CHARS = 1000;
const WINDOW_OVERLAP = 128;

type Classifier = (text: string) => Promise<Array<{ label: string; score: number }>>;

let classifierPromise: Promise<Classifier> | null = null;

async function getClassifier(): Promise<Classifier> {
  if (!classifierPromise) {
    classifierPromise = (async () => {
      const { pipeline } = await import('@huggingface/transformers');
      const pipe = await pipeline('text-classification', MODEL_ID, {
        // repo ships exactly one file: model.quant.onnx at the root. dtype 'fp32'
        // only steers file selection (no '_quantized' suffix appended) — the
        // graph itself is int8 regardless of the label.
        subfolder: '',
        model_file_name: 'model.quant',
        dtype: 'fp32',
      });
      return async (text: string) => {
        const out = (await pipe(text)) as Array<{ label: string; score: number }>;
        return out;
      };
    })();
    classifierPromise.catch(() => {
      classifierPromise = null; // allow retry after a failed load
    });
  }
  return classifierPromise;
}

function windows(text: string): string[] {
  if (text.length <= WINDOW_CHARS) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += WINDOW_CHARS - WINDOW_OVERLAP) {
    out.push(text.slice(i, i + WINDOW_CHARS));
    if (i + WINDOW_CHARS >= text.length) break;
  }
  return out;
}

export function verdictFor(score: number): InjectionVerdict {
  if (score >= ALERT_THRESHOLD) return 'alert';
  if (score < CLEAN_THRESHOLD) return 'clean';
  return 'review';
}

/** Screen untrusted text for live prompt injection. Never throws. */
export async function screenText(text: string): Promise<ScreenResult> {
  if (!text.trim()) return { verdict: 'clean', score: 0, windowsScored: 0 };
  try {
    const classify = await getClassifier();
    const chunks = windows(text);
    let max = 0;
    for (const chunk of chunks) {
      const results = await classify(chunk);
      // attack = LABEL_1 (config ships no id2label); fall back to second entry
      const attack =
        results.find((r) => r.label === 'LABEL_1')?.score ??
        results[1]?.score ??
        0;
      if (attack > max) max = attack;
    }
    return { verdict: verdictFor(max), score: max, windowsScored: chunks.length };
  } catch (e) {
    return {
      verdict: 'unavailable',
      score: 0,
      windowsScored: 0,
      error: e instanceof Error ? e.message.slice(0, 120) : 'screen failed',
    };
  }
}
