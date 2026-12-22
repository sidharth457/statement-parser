export type Modality = "TEXT" | "IMAGES";

export interface ExtractedTransaction {
  date: string | null;
  description: string;
  /** Signed integer cents: money in is positive, money out is negative. */
  amount: number | null;
}

export interface ExtractedAccount {
  name: string | null;
  number: string | null;
  startingBalance: number | null;
  endingBalance: number | null;
  transactions: ExtractedTransaction[];
}

export interface ExtractedStatement {
  currency: string | null;
  bankName: string | null;
  accountHolderName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  accounts: ExtractedAccount[];
}

export interface Usage {
  model: string;
  modality: Modality;
  inputTokens: number;
  outputTokens: number;
  seconds: number;
}

export interface AuthenticitySignal {
  type: "EDITOR_PRODUCER" | "IMAGE_EMBEDDED_TRANSACTIONS";
  severity: "MEDIUM" | "HIGH";
  detail: string;
}

export interface ReconResult {
  passed: boolean;
  reason: string;
  computedEnding: number | null;
  difference: number | null;
}

export type ErrorCode =
  | "INVALID_PDF"
  | "PASSWORD_PROTECTED"
  | "TOO_MANY_PAGES"
  | "FILE_NOT_FOUND"
  | "AI_KEY_REJECTED"
  | "AI_NO_CREDIT"
  | "EXTRACTION_FAILED";
