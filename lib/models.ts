/** The exact models used. The page shows these, so change them only here. */
export const FAST_MODEL = "gpt-5.6-luna";
export const STRONG_MODEL = "claude-sonnet-5";

export interface AiKeys {
  /** Required: checks, scans and hard statements all need it. */
  anthropic: string;
  /** Optional: a cheaper first read of text PDFs. */
  openai: string | null;
}

export const modelsFor = (keys: AiKeys) =>
  keys.openai ? [FAST_MODEL, STRONG_MODEL] : [STRONG_MODEL];
