/**
 * Shared vocabulary of the favorite-prompts plugin: names, record types, and
 * HTTP bodies. Types only — the zod record schema lives in `domain.ts` so the
 * browser bundle never carries zod.
 */
/** Storage domain name; `UNIT_NAME_RE` forbids hyphens. */
export declare const PROMPT_DOMAIN = "favorite_prompts";
/** Table holding one record per saved prompt. */
export declare const PROMPT_TABLE = "prompts";
/** Same-origin HTTP route serving the browser half. */
export declare const PROMPT_ROUTE = "/favorite-prompts";
/** Origin message of a saved prompt. Reference only; never part of identity. */
export interface PromptSourceRef {
    sessionId: string;
    seq: number;
}
/** One saved prompt. */
export interface PromptRecord {
    id: string;
    /**
     * Mention name (`@name`) and chip label. Minted by the host on create and
     * backfilled for records that predate mentions; hand-editable to any name
     * the host's validator accepts. Absent only before the host has opened the
     * domain that holds the record.
     */
    name?: string | undefined;
    text: string;
    createdAt: number;
    /** Absent for prompts typed by hand; `| undefined` because zod emits it. */
    source?: PromptSourceRef | undefined;
}
/** Successful list answer. */
export interface PromptListResponse {
    ok: true;
    items: PromptRecord[];
}
/** Successful single-record answer. */
export interface PromptItemResponse {
    ok: true;
    item: PromptRecord;
}
/** Successful delete/restore answer. */
export interface PromptOkResponse {
    ok: true;
}
/** Failed answer; `error` is one sentence shown in a toast. */
export interface PromptErrorResponse {
    ok: false;
    error: string;
}
/** Every answer of the route. */
export type PromptResponse = PromptListResponse | PromptItemResponse | PromptOkResponse | PromptErrorResponse;
/** Parsed request handed to the protocol layer. */
export interface PromptRequest {
    method: string;
    /** `id` query parameter, when present. */
    queryId?: string;
    /** Parsed JSON body, or undefined when absent/invalid. */
    body?: unknown;
}
