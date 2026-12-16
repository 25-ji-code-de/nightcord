export type RepeatEntry = { actor: string; content: string; timestamp: number };
export class MessagePolicy {
  static EDIT_MS: number;
  static RECALL_MS: number;
  static EDIT_LIMIT: number;
  static layout(text: string, plain?: boolean): { ai: boolean; prefix: string; parts: string[]; locks: { raw: string; type: string; id?: string }[] };
  static edit(text: string, parts: unknown, plain?: boolean): { code: string; text?: never } | { text: string; code?: never };
  static WINDOW_MS: number;
  static PERSONAL_LIMIT: number;
  static GROUP_MESSAGES: number;
  static GROUP_SENDERS: number;
  static body(text: string): string;
  static analyze(text: string): { length: number; emojis: number; lines: number; reason: string | null };
  static fingerprint(text: string): string;
  static similar(a: string, b: string): boolean;
  static decide(recent: RepeatEntry[], actor: string, content: string, now: number): { allowed: boolean; retryAfter: number; repeated: boolean };
}
