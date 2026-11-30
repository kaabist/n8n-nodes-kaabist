// Every call to the Kaabist API goes through here: the credential's key and base URL, JSON in and
// out, cursor pagination, and the presigned redirects artifacts and screenshots answer with.
import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	IWebhookFunctions,
	JsonObject,
	RequestPath,
	WithRequestTarget,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, requestUrl } from 'n8n-workflow';
import type { KaabistErrorBody, Page } from './types';

export const CREDENTIAL_TYPE = 'kaabistApi';
export const DEFAULT_BASE_URL = 'https://api.kaab.ist/v1';
const USER_AGENT = 'n8n-nodes-kaabist';
/** Requests that do not long-poll. */
const REQUEST_TIMEOUT_MS = 60_000;
/** How much longer than its `Prefer: wait` a long-poll may take before it counts as timed out. */
const LONG_POLL_GRACE_MS = 15_000;

export type KaabistContext =
	| IExecuteFunctions
	| ILoadOptionsFunctions
	| IHookFunctions
	| IWebhookFunctions;

export interface RequestOptions {
	qs?: IDataObject;
	body?: IDataObject;
	headers?: Record<string, string>;
	/** Seconds the API may hold the request open (`Prefer: wait`, 1–60). */
	waitSeconds?: number;
}

async function baseUrl(ctx: KaabistContext): Promise<string> {
	const credentials = await ctx.getCredentials<{ baseUrl?: string }>(CREDENTIAL_TYPE);
	const base = (credentials.baseUrl ?? '').trim();
	return base === '' ? DEFAULT_BASE_URL : base;
}

function requestOptions(
	method: IHttpRequestMethods,
	base: string,
	path: RequestPath,
	options: RequestOptions,
): WithRequestTarget<IHttpRequestOptions> {
	const headers: Record<string, string> = {
		Accept: 'application/json',
		'User-Agent': USER_AGENT,
		...options.headers,
	};
	if (options.waitSeconds !== undefined) headers.Prefer = `wait=${options.waitSeconds}`;
	const request: WithRequestTarget<IHttpRequestOptions> = {
		method,
		url: requestUrl`${base}${path}`,
		headers,
		json: true,
		timeout:
			options.waitSeconds === undefined
				? REQUEST_TIMEOUT_MS
				: options.waitSeconds * 1000 + LONG_POLL_GRACE_MS,
	};
	if (options.qs !== undefined) request.qs = options.qs;
	if (options.body !== undefined) request.body = options.body;
	return request;
}

/** One request; the parsed JSON body (`undefined` for a `204`). */
export async function kaabistApiRequest<T>(
	ctx: KaabistContext,
	method: IHttpRequestMethods,
	path: RequestPath,
	options: RequestOptions = {},
): Promise<T> {
	const request = requestOptions(method, await baseUrl(ctx), path, options);
	return (await ctx.helpers.httpRequestWithAuthentication.call(ctx, CREDENTIAL_TYPE, request)) as T;
}

/** Every row of a list, or the first `limit`, following `next_cursor`. */
export async function kaabistApiRequestAllItems<T>(
	ctx: KaabistContext,
	path: RequestPath,
	qs: IDataObject = {},
	limit?: number,
): Promise<T[]> {
	const rows: T[] = [];
	let cursor: string | null = null;
	do {
		const pageSize = limit === undefined ? 100 : Math.min(100, limit - rows.length);
		const query: IDataObject = { ...qs, limit: pageSize };
		if (cursor !== null) query.cursor = cursor;
		const page = await kaabistApiRequest<Page<T>>(ctx, 'GET', path, { qs: query });
		rows.push(...page.data);
		cursor = page.next_cursor;
	} while (cursor !== null && (limit === undefined || rows.length < limit));
	return limit === undefined ? rows : rows.slice(0, limit);
}

export interface Download {
	body: Buffer;
	contentType: string | undefined;
	fileName: string | undefined;
}

function header(response: IN8nHttpFullResponse, name: string): string | undefined {
	const value = response.headers[name];
	if (Array.isArray(value)) return value[0];
	return typeof value === 'string' ? value : undefined;
}

function fileNameFrom(disposition: string | undefined): string | undefined {
	if (disposition === undefined) return undefined;
	const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
	if (star?.[1] !== undefined) return decodeURIComponent(star[1]);
	const plain = /filename="?([^";]+)"?/i.exec(disposition);
	return plain?.[1];
}

function errorBody(body: unknown): JsonObject {
	const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body ?? '');
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed === 'object' && parsed !== null) return parsed as JsonObject;
	} catch {
		// not JSON: the message below carries the raw text
	}
	return { message: text };
}

/**
 * A file behind one of Kaabist's presigned redirects (artifacts, screenshots, snapshots). The
 * redirect is read without following it, so the API key is never sent to the storage host.
 */
export async function kaabistDownload(
	ctx: IExecuteFunctions,
	path: RequestPath,
	qs: IDataObject = {},
): Promise<Download> {
	const request = requestOptions('GET', await baseUrl(ctx), path, { qs });
	const first = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, CREDENTIAL_TYPE, {
		...request,
		json: false,
		encoding: 'arraybuffer',
		disableFollowRedirect: true,
		ignoreHttpStatusErrors: true,
		returnFullResponse: true,
	})) as IN8nHttpFullResponse;

	let response = first;
	const location = header(first, 'location');
	if (first.statusCode >= 300 && first.statusCode < 400 && location !== undefined) {
		response = (await ctx.helpers.httpRequest({
			method: 'GET',
			url: location,
			encoding: 'arraybuffer',
			returnFullResponse: true,
			timeout: REQUEST_TIMEOUT_MS,
		})) as IN8nHttpFullResponse;
	} else if (first.statusCode >= 400) {
		const body = errorBody(first.body);
		const kaabist = (body as unknown as Partial<KaabistErrorBody>).error;
		throw new NodeApiError(ctx.getNode(), body, {
			httpCode: String(first.statusCode),
			message: kaabist?.message,
			description: kaabist?.code,
		});
	}
	const body = Buffer.isBuffer(response.body)
		? response.body
		: Buffer.from(response.body as ArrayBuffer);
	return {
		body,
		contentType: header(response, 'content-type'),
		fileName: fileNameFrom(header(response, 'content-disposition')),
	};
}

/**
 * A Kaabist error as an n8n error: the API's message, its code and request id as the detail. An
 * error the node raised itself passes through unchanged.
 */
export function apiError(
	ctx: KaabistContext,
	error: unknown,
	itemIndex?: number,
): NodeApiError | NodeOperationError {
	if (error instanceof NodeApiError || error instanceof NodeOperationError) return error;
	const response = (error as { response?: { status?: number; data?: unknown; body?: unknown } })
		.response;
	const kaabist = ((response?.data ?? response?.body) as Partial<KaabistErrorBody> | undefined)
		?.error;
	if (kaabist === undefined || typeof kaabist.message !== 'string') {
		return new NodeApiError(ctx.getNode(), error as JsonObject, { itemIndex });
	}
	// Built from the envelope alone: handed the raw response, NodeApiError would replace the
	// description with the envelope's message.
	const detail = [kaabist.code, kaabist.request_id ? `request ${kaabist.request_id}` : undefined]
		.filter((part) => part !== undefined)
		.join(' · ');
	return new NodeApiError(ctx.getNode(), { ...kaabist } as JsonObject, {
		itemIndex,
		message: kaabist.message,
		description: detail,
		httpCode: response?.status === undefined ? undefined : String(response.status),
	});
}
