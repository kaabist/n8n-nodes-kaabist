// A stand-in for n8n's execution contexts: parameters from a plain object, HTTP calls answered by
// a queue of canned responses and recorded for assertions.
import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestOptions,
	INode,
	IWebhookFunctions,
} from 'n8n-workflow';
import { vi } from 'vitest';

export interface Call {
	authenticated: boolean;
	options: IHttpRequestOptions;
}

export type Responder = (options: IHttpRequestOptions) => unknown;

const NODE: INode = {
	id: 'node-1',
	name: 'Kaabist',
	type: '@kaabist/n8n-nodes-kaabist.kaabist',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

function lookup(params: IDataObject, path: string): unknown {
	let value: unknown = params;
	for (const key of path.split('.')) {
		if (typeof value !== 'object' || value === null) return undefined;
		value = (value as IDataObject)[key];
	}
	return value;
}

function parameterReader(params: IDataObject) {
	return (
		name: string,
		indexOrFallback?: unknown,
		fallback?: unknown,
		options?: { extractValue?: boolean },
	): unknown => {
		// Execute contexts pass (name, index, fallback, options); load-options contexts pass
		// (name, fallback, options).
		const indexed = typeof indexOrFallback === 'number';
		const fallbackValue = indexed ? fallback : indexOrFallback;
		const extract = (indexed ? options : (fallback as typeof options))?.extractValue ?? false;
		const value = lookup(params, name);
		if (value === undefined) return fallbackValue;
		if (extract && typeof value === 'object' && value !== null && 'value' in value) {
			return (value as IDataObject).value;
		}
		return value;
	};
}

export function fakeHttp(responders: Responder[]) {
	const calls: Call[] = [];
	const queue = [...responders];
	const answer = (authenticated: boolean) => async (options: IHttpRequestOptions) => {
		calls.push({ authenticated, options: { ...options, url: String(options.url) } });
		const next = queue.shift();
		if (next === undefined)
			throw new Error(`Unexpected request ${options.method} ${String(options.url)}`);
		return next(options);
	};
	return {
		calls,
		httpRequestWithAuthentication: vi.fn(async (_type: string, options: IHttpRequestOptions) =>
			answer(true)(options),
		),
		httpRequest: vi.fn(answer(false)),
	};
}

export function fakeExecute(
	params: IDataObject,
	responders: Responder[],
	extra: { continueOnFail?: boolean; baseUrl?: string } = {},
) {
	const http = fakeHttp(responders);
	const context = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: parameterReader(params),
		getNode: () => NODE,
		getExecutionId: () => 'exec-1',
		continueOnFail: () => extra.continueOnFail ?? false,
		getCredentials: async () => ({
			apiKey: 'sk_test_x',
			baseUrl: extra.baseUrl ?? 'https://api.kaab.ist/v1',
		}),
		helpers: {
			httpRequestWithAuthentication: http.httpRequestWithAuthentication,
			httpRequest: http.httpRequest,
			prepareBinaryData: async (body: Buffer, fileName?: string, mimeType?: string) => ({
				data: body.toString('base64'),
				fileName,
				mimeType: mimeType ?? 'application/octet-stream',
			}),
			returnJsonArray: (rows: IDataObject[]) => rows.map((json) => ({ json })),
		},
	};
	return { context: context as unknown as IExecuteFunctions, calls: http.calls };
}

export function fakeHook(
	params: IDataObject,
	responders: Responder[],
	staticData: IDataObject = {},
) {
	const http = fakeHttp(responders);
	const context = {
		getNodeParameter: parameterReader(params),
		getNode: () => NODE,
		getNodeWebhookUrl: () => 'https://n8n.example.com/webhook/abc/webhook',
		getWorkflow: () => ({ id: 'wf-1', name: 'Orders', active: true }),
		getWorkflowStaticData: () => staticData,
		getCredentials: async () => ({ apiKey: 'sk_live_x', baseUrl: 'https://api.kaab.ist/v1' }),
		logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
		helpers: {
			httpRequestWithAuthentication: http.httpRequestWithAuthentication,
			httpRequest: http.httpRequest,
		},
	};
	return { context: context as unknown as IHookFunctions, calls: http.calls, staticData };
}

export function fakeWebhook(
	params: IDataObject,
	request: { rawBody: string; headers: Record<string, string> },
	responders: Responder[],
	staticData: IDataObject,
) {
	const http = fakeHttp(responders);
	const sent: { status?: number; body?: unknown } = {};
	const response = {
		status(code: number) {
			sent.status = code;
			return response;
		},
		json(body: unknown) {
			sent.body = body;
			return response;
		},
	};
	const context = {
		getRequestObject: () => ({
			rawBody: Buffer.from(request.rawBody, 'utf8'),
			headers: request.headers,
			readRawBody: async () => undefined,
		}),
		getResponseObject: () => response,
		getNodeParameter: parameterReader(params),
		getNode: () => NODE,
		getWorkflowStaticData: () => staticData,
		getCredentials: async () => ({ apiKey: 'sk_live_x', baseUrl: 'https://api.kaab.ist/v1' }),
		logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
		helpers: {
			httpRequestWithAuthentication: http.httpRequestWithAuthentication,
			httpRequest: http.httpRequest,
			returnJsonArray: (rows: IDataObject[]) => rows.map((json) => ({ json })),
		},
	};
	return { context: context as unknown as IWebhookFunctions, calls: http.calls, sent };
}

/** An HTTP error shaped like the one n8n's request helper throws. */
export function httpError(status: number, body: IDataObject): Error {
	return Object.assign(new Error(`Request failed with status code ${status}`), {
		httpCode: String(status),
		response: { status, data: body },
	});
}
