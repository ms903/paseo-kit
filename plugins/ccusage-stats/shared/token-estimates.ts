// Default ratios from the Turn Speed meter; calibrated client rates can use a model-specific ratio.
export const DEFAULT_CHARS_PER_TOKEN = 3.6;
/** Reasoning prose encodes more characters per token than visible answers,
 * and the calibrated visible ratio is additionally biased low: usage
 * `output` counts tool-call arguments, which never stream as text. Measured
 * across ~41k reasoning tokens of real OpenCode + local reasoning sessions:
 * streamed reasoning text runs ~3.7 characters per reasoning token, so the
 * thinking estimate uses this dedicated ratio instead of the model's
 * visible-text calibration. */
export const REASONING_CHARS_PER_TOKEN = 3.7;
