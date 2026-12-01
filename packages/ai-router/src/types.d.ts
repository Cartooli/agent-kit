// Hand-written types for TypeScript callers. The package itself is plain ESM with no build step (like the rest of this repo).
export interface Usage { inputTokens: number; outputTokens: number; cachedInputTokens: number }
export interface ChatRequest { model: string; messages: Message[]; maxTokens: number; temperature: number; json?: boolean; signal?: AbortSignal }
export interface Message { role: 'system' | 'user' | 'assistant'; content: string }
export interface ChatResult { text: string; usage: Usage; model: string; provider: string; latencyMs: number }
export interface Provider { id: string; available(): boolean; chat(req: ChatRequest): Promise<ChatResult> }
export interface Cache { get(key: string): unknown | Promise<unknown>; set(key: string, value: unknown, ttlMs?: number): void | Promise<void> }
export interface Attempt { tier: string; model: string; provider: string; status: 'ok' | 'invalid' | 'error' | 'skipped'; reason?: string; httpStatus?: number | null; latencyMs?: number }
export interface RouteRequest {
  route?: string; messages: Message[]; app?: string; user?: string; ip?: string; turnstileToken?: string;
  paid?: boolean; tier?: string; json?: boolean; maxTokens?: number; temperature?: number; noCache?: boolean;
  validate?: (r: RouteResult) => boolean | { ok: boolean; reason?: string } | Promise<boolean | { ok: boolean; reason?: string }>;
  signal?: AbortSignal;
}
export interface RouteResult {
  text: string; usage: Usage; model: string; providerModel: string; provider: string; tier: string; startTier: string;
  costUsd: number; listCostUsd: number; latencyMs: number; cached: boolean; valid: boolean; escalated: boolean;
  attempts: Attempt[]; route: string; escalationBlocked?: string;
}
export interface Router { complete(req: RouteRequest): Promise<RouteResult> }
export function createRouter(opts: { config: unknown; providers: Record<string, Provider>; cache?: Cache; budget?: unknown; hooks?: Array<(ctx: any) => Promise<void>>; logger?: (e: any) => void }): Router;
export function createDefaultRouter(opts?: { config?: unknown; env?: Record<string, string | undefined>; fetch?: typeof fetch; cache?: Cache; hooks?: Array<(ctx: any) => Promise<void>>; logger?: (e: any) => void }): Router;
export function shadow<T>(opts: { primary: (input: any) => Promise<T>; candidate: (input: any, ctx: { signal: AbortSignal }) => Promise<unknown>; input: any; log?: (e: any) => void; sampleRate?: number; timeoutMs?: number; logContent?: boolean }): Promise<T>;
