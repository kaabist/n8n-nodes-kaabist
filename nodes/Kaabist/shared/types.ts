// The parts of Kaabist's wire formats these nodes read. The full contract is the OpenAPI document
// at https://api.kaab.ist/v1/openapi.json; fields not named here pass through untouched.
import type { IDataObject } from 'n8n-workflow';

export const JOB_STATUSES = [
	'queued',
	'running',
	'awaiting_input',
	'needs_attention',
	'succeeded',
	'failed',
	'canceled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** No further transition is possible. */
export const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['succeeded', 'failed', 'canceled']);

/** A job that waits for somebody: a value (`awaiting_input`) or a decision (`needs_attention`). */
export const PARKED_STATUSES: ReadonlySet<string> = new Set(['awaiting_input', 'needs_attention']);

export interface Job extends IDataObject {
	id: string;
	status: JobStatus;
}

export interface Page<T> {
	data: T[];
	next_cursor: string | null;
}

export interface ProgramObject extends IDataObject {
	id: string;
	name: string;
	description: string | null;
	latest_version: number;
	aliases: Record<string, number>;
}

/** A program input (https://docs.kaab.ist/reference/dsl/inputs): a bare type name, or the full object. */
export type InputSpec =
	| string
	| {
			type?: string;
			required?: boolean;
			default?: unknown;
			values?: unknown[];
			description?: string;
	  };

export interface ProgramVersionObject extends IDataObject {
	version: number;
	definition: IDataObject & { inputs?: Record<string, InputSpec> };
}

/** The signed body every webhook delivery carries (`format: standard`). */
export interface WebhookEvent extends IDataObject {
	id: string;
	type: string;
	created_at: string;
	org: string;
	mode: string;
	data: IDataObject;
}

/** Kaabist's error envelope: `{ error: { code, message, details?, request_id } }`. */
export interface KaabistErrorBody {
	error: { code: string; message: string; request_id?: string };
}
