import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError, requestPath } from 'n8n-workflow';
import { cleanInputs, programRef, splitList, splitProgramRef } from '../shared/programs';
import {
	kaabistApiRequest,
	kaabistApiRequestAllItems,
	kaabistDownload,
	type Download,
} from '../shared/transport';
import type { Job } from '../shared/types';
import { MAX_WAIT_SECONDS, waitForJob } from '../shared/wait';

const forJob = (operation: string[]) => ({ show: { resource: ['job'], operation } });
const forSource = (operation: string[], source: string) => ({
	show: { resource: ['job'], operation, source: [source] },
});

const JOB_ID: INodeProperties = {
	displayName: 'Job ID',
	name: 'jobId',
	type: 'string',
	required: true,
	default: '',
	placeholder: 'job_01J9...',
	description: 'The ID of the job, for example from a previous Kaabist node or a Kaabist Trigger',
};

const WAIT_FIELDS = (operation: string[], showWhen: IDataObject = {}): INodeProperties[] => [
	{
		displayName: 'Timeout (Seconds)',
		name: 'timeout',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 300,
		displayOptions: { show: { resource: ['job'], operation, ...showWhen } },
		description:
			'How long to wait for the job. A job still queued or running after this fails the node with its last state.',
	},
	{
		displayName: 'Output',
		name: 'output',
		type: 'options',
		options: [
			{
				name: 'Extracted Data',
				value: 'data',
				description:
					"The job's extracted data when it succeeded; the whole job otherwise (parked, failed)",
			},
			{
				name: 'Whole Job',
				value: 'job',
				description: 'The job envelope: status, data, warnings, meta, progress',
			},
		],
		default: 'data',
		displayOptions: { show: { resource: ['job'], operation, ...showWhen } },
	},
	{
		displayName: 'Error on Failed Job',
		name: 'errorOnFailure',
		type: 'boolean',
		default: true,
		displayOptions: { show: { resource: ['job'], operation, ...showWhen } },
		description:
			'Whether a job that ends failed makes the node fail. Off, the failed job is passed on like any other.',
	},
];

export const jobDescription: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['job'] } },
		options: [
			{
				name: 'Cancel',
				value: 'cancel',
				description: 'Cancel a queued, running or parked job',
				action: 'Cancel a job',
			},
			{
				name: 'Delete',
				value: 'delete',
				description: 'Delete a finished job from the organisation',
				action: 'Delete a job',
			},
			{
				name: 'Download Artifact',
				value: 'downloadArtifact',
				description: 'Download a file the job stored, such as a downloaded report',
				action: 'Download a job artifact',
			},
			{
				name: 'Estimate',
				value: 'estimate',
				description: 'Estimate the credits a run would cost, without running it',
				action: 'Estimate a job',
			},
			{
				name: 'Get',
				value: 'get',
				description: 'Get a job',
				action: 'Get a job',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'Get many jobs',
				action: 'Get many jobs',
			},
			{
				name: 'Get Screenshot',
				value: 'getScreenshot',
				description: 'Download a screenshot of the page a job saw',
				action: 'Get a job screenshot',
			},
			{
				name: 'Provide Input',
				value: 'provideInput',
				description: 'Answer a job waiting for a value, such as a 2FA code',
				action: 'Provide input to a job',
			},
			{
				name: 'Resume',
				value: 'resume',
				description: 'Resume a job that needs attention',
				action: 'Resume a job',
			},
			{
				name: 'Run',
				value: 'run',
				description: 'Run a program, or extract data from a URL',
				action: 'Run a job',
			},
			{
				name: 'Wait',
				value: 'wait',
				description: 'Wait until a job finishes or parks',
				action: 'Wait for a job',
			},
		],
		default: 'run',
	},

	// ── Run / Estimate ────────────────────────────────────────────────────────────────────────
	{
		displayName: 'Source',
		name: 'source',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'Program',
				value: 'program',
				description: 'A program built in the Kaabist panel or pushed from code',
			},
			{
				name: 'URL',
				value: 'url',
				description: 'One page and an extract schema, without a program',
			},
		],
		default: 'program',
		displayOptions: forJob(['run', 'estimate']),
	},
	{
		displayName: 'Program',
		name: 'program',
		type: 'resourceLocator',
		required: true,
		default: { mode: 'list', value: '' },
		displayOptions: forSource(['run', 'estimate'], 'program'),
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: { searchListMethod: 'searchPrograms', searchable: true },
			},
			{
				displayName: 'By Name',
				name: 'name',
				type: 'string',
				placeholder: 'acme-report',
			},
		],
	},
	{
		displayName: 'Version',
		name: 'programVersion',
		type: 'string',
		default: '',
		placeholder: 'production',
		displayOptions: forSource(['run', 'estimate'], 'program'),
		description:
			'A version number or an alias such as production. Leave empty for the latest published version.',
	},
	{
		displayName: 'Inputs',
		name: 'inputsMode',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'Map Each Input',
				value: 'mapper',
				description: "One field for each input the program's version declares",
			},
			{ name: 'Using JSON', value: 'json', description: 'An object of input names and values' },
		],
		default: 'mapper',
		displayOptions: forSource(['run', 'estimate'], 'program'),
	},
	{
		displayName: 'Inputs',
		name: 'inputs',
		type: 'resourceMapper',
		noDataExpression: true,
		default: { mappingMode: 'defineBelow', value: null },
		required: true,
		typeOptions: {
			loadOptionsDependsOn: ['program.value', 'programVersion'],
			resourceMapper: {
				resourceMapperMethod: 'getProgramInputs',
				mode: 'add',
				fieldWords: { singular: 'input', plural: 'inputs' },
				addAllFields: true,
				multiKeyMatch: false,
				// A program without inputs is normal, not an error; the notice from
				// getProgramInputs says so. Expressions per input, or the JSON mode, cover what
				// automatic mapping would.
				supportAutoMap: false,
				hideNoDataError: true,
			},
		},
		displayOptions: {
			show: {
				resource: ['job'],
				operation: ['run', 'estimate'],
				source: ['program'],
				inputsMode: ['mapper'],
			},
		},
	},
	{
		displayName: 'Inputs (JSON)',
		name: 'inputsJson',
		type: 'json',
		default: '{}',
		displayOptions: {
			show: {
				resource: ['job'],
				operation: ['run', 'estimate'],
				source: ['program'],
				inputsMode: ['json'],
			},
		},
		description: 'For example {"email": "me@example.com", "report_id": "42"}',
	},
	{
		displayName: 'URL',
		name: 'url',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'https://example.com/products/42',
		displayOptions: forSource(['run', 'estimate'], 'url'),
		description: 'The page to read',
	},
	{
		displayName: 'Extract Schema',
		name: 'extract',
		type: 'json',
		required: true,
		default: '{\n  "title": "h1"\n}',
		displayOptions: forSource(['run', 'estimate'], 'url'),
		description:
			'Field names mapped to a CSS selector or a field object. See https://docs.kaab.ist/reference/dsl/fields.',
	},
	{
		displayName: 'Wait for Completion',
		name: 'waitForCompletion',
		type: 'boolean',
		default: true,
		displayOptions: forJob(['run']),
		description:
			'Whether to wait until the job finishes or parks. Off, the node returns the queued job at once; a Kaabist Trigger or the Wait operation can pick it up later.',
	},
	...WAIT_FIELDS(['run'], { waitForCompletion: [true] }),
	{
		displayName: 'Options',
		name: 'runOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: forJob(['run', 'estimate']),
		options: [
			{
				displayName: 'Cache Max Age (Seconds)',
				name: 'cacheMaxAge',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 300,
				description:
					'Reuse a result of the same page this recent instead of reading it again. Only for a single page read without a session or inputs.',
			},
			{
				displayName: 'Dry Run',
				name: 'dryRun',
				type: 'boolean',
				default: false,
				description:
					'Whether to stop before the first step marked as a side effect, such as a form submission',
			},
			{
				displayName: 'Idempotency Key',
				name: 'idempotencyKey',
				type: 'string',
				default: '',
				description:
					'Sending the same key and body again within 24 hours returns the first job instead of starting another. By default the node uses one key per execution, item and request, so a retried node does not run twice while an AI agent can call it again with a different request.',
			},
			{
				displayName: 'Max Tier',
				name: 'maxTier',
				type: 'options',
				options: [
					{ name: 'HTTP', value: 'http' },
					{ name: 'Browser', value: 'browser' },
					{ name: 'Apex', value: 'apex' },
				],
				default: 'browser',
				description: 'The highest tier the job may escalate to. Higher tiers cost more credits.',
			},
			{
				displayName: 'Region',
				name: 'region',
				type: 'options',
				options: [
					{ name: 'EU', value: 'eu' },
					{ name: 'US', value: 'us' },
				],
				default: 'eu',
				description: 'Where the job runs. Defaults to the organisation region.',
			},
			{
				displayName: 'Session',
				name: 'session',
				type: 'string',
				default: '',
				description: 'The name of a saved login session to run with',
			},
			{
				displayName: 'Strict',
				name: 'strict',
				type: 'boolean',
				default: false,
				description:
					'Whether a missing or invalid field fails the job instead of coming back as a warning',
			},
			{
				displayName: 'Tags',
				name: 'tags',
				type: 'string',
				default: '',
				placeholder: 'customer:42, nightly',
				description: 'Comma-separated tags to find the job by later',
			},
			{
				displayName: 'Webhook URL',
				name: 'webhookUrl',
				type: 'string',
				default: '',
				description: "A URL that receives this job's events, signed with the organisation's secret",
			},
		],
	},

	// ── Get Many ──────────────────────────────────────────────────────────────────────────────
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		displayOptions: forJob(['getAll']),
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		displayOptions: { show: { resource: ['job'], operation: ['getAll'], returnAll: [false] } },
		description: 'Max number of results to return',
	},
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: forJob(['getAll']),
		options: [
			{
				displayName: 'Created After',
				name: 'createdAfter',
				type: 'dateTime',
				default: '',
			},
			{
				displayName: 'Created Before',
				name: 'createdBefore',
				type: 'dateTime',
				default: '',
			},
			{
				displayName: 'Program',
				name: 'program',
				type: 'string',
				default: '',
				description: 'Program name or ID',
			},
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				options: [
					{ name: 'Awaiting Input', value: 'awaiting_input' },
					{ name: 'Canceled', value: 'canceled' },
					{ name: 'Failed', value: 'failed' },
					{ name: 'Needs Attention', value: 'needs_attention' },
					{ name: 'Queued', value: 'queued' },
					{ name: 'Running', value: 'running' },
					{ name: 'Succeeded', value: 'succeeded' },
				],
				default: 'succeeded',
			},
			{
				displayName: 'Tag',
				name: 'tag',
				type: 'string',
				default: '',
			},
		],
	},

	// ── Operations on one job ─────────────────────────────────────────────────────────────────
	{
		...JOB_ID,
		displayOptions: forJob([
			'get',
			'wait',
			'provideInput',
			'resume',
			'cancel',
			'delete',
			'downloadArtifact',
			'getScreenshot',
		]),
	},
	...WAIT_FIELDS(['wait']),
	{
		displayName: 'Input Name',
		name: 'inputName',
		type: 'string',
		required: true,
		default: '={{ $json.input_request?.name }}',
		displayOptions: forJob(['provideInput']),
		description: "The name the job asks for, in the job's input_request.name",
	},
	{
		displayName: 'Value',
		name: 'inputValue',
		type: 'string',
		typeOptions: { password: true },
		required: true,
		default: '',
		displayOptions: forJob(['provideInput']),
		description: 'The value to give, such as the code from an SMS',
	},
	{
		displayName: 'Wait for Completion',
		name: 'waitAfterInput',
		type: 'boolean',
		default: true,
		displayOptions: forJob(['provideInput', 'resume']),
		description: 'Whether to wait until the job finishes or parks again',
	},
	...WAIT_FIELDS(['provideInput', 'resume'], { waitAfterInput: [true] }),
	{
		displayName: 'Action',
		name: 'resumeAction',
		type: 'options',
		noDataExpression: true,
		displayOptions: forJob(['resume']),
		options: [
			{
				name: 'Abort',
				value: 'abort',
				description: 'Cancel the job',
			},
			{
				name: 'Apply Proposal',
				value: 'apply',
				description: 'Apply a fix Kaabist proposed and carry on',
			},
			{
				name: 'Continue',
				value: 'continue',
				description: 'Carry on, for example after someone solved the obstacle in the live view',
			},
			{
				name: 'Retry From Checkpoint',
				value: 'retry_from',
				description: 'Run again from a checkpoint',
			},
			{
				name: 'Skip Step',
				value: 'skip_step',
				description: 'Skip the step the job stopped at',
			},
		],
		default: 'continue',
	},
	{
		displayName: 'Proposal ID',
		name: 'proposalId',
		type: 'string',
		required: true,
		default: '={{ $json.attention?.proposal?.id }}',
		displayOptions: { show: { resource: ['job'], operation: ['resume'], resumeAction: ['apply'] } },
	},
	{
		displayName: 'Promote',
		name: 'promote',
		type: 'boolean',
		default: false,
		displayOptions: { show: { resource: ['job'], operation: ['resume'], resumeAction: ['apply'] } },
		description: 'Whether to also publish the fix as a new version of the program',
	},
	{
		displayName: 'Checkpoint',
		name: 'checkpoint',
		type: 'string',
		required: true,
		default: '={{ $json.attention?.checkpoint }}',
		displayOptions: {
			show: { resource: ['job'], operation: ['resume'], resumeAction: ['retry_from'] },
		},
		description: 'A checkpoint ID (ckp_…) or name',
	},
	{
		displayName: 'Artifact Name',
		name: 'artifactName',
		type: 'string',
		required: true,
		default: 'final',
		displayOptions: forJob(['downloadArtifact']),
		description: "The artifact's name, as the job's meta.artifacts lists it",
	},
	{
		displayName: 'Step',
		name: 'step',
		type: 'string',
		default: '',
		placeholder: 'steps[4]',
		displayOptions: forJob(['getScreenshot']),
		description: 'The step to take the screenshot of. Leave empty for the last step.',
	},
	{
		displayName: 'Put Output File in Field',
		name: 'binaryPropertyName',
		type: 'string',
		required: true,
		default: 'data',
		displayOptions: forJob(['downloadArtifact', 'getScreenshot']),
		hint: 'The name of the output binary field to put the file in',
	},
];

// ── Execution ─────────────────────────────────────────────────────────────────────────────────

function parseJson(this: IExecuteFunctions, name: string, i: number): IDataObject {
	const raw = this.getNodeParameter(name, i) as string | IDataObject;
	if (typeof raw !== 'string') return raw;
	try {
		const parsed: unknown = JSON.parse(raw === '' ? '{}' : raw);
		if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
			return parsed as IDataObject;
		}
	} catch {
		// reported below
	}
	throw new NodeOperationError(this.getNode(), `The field "${name}" must be a JSON object`, {
		itemIndex: i,
	});
}

/** The `POST /jobs` body the Run and Estimate operations send. */
export function jobBody(this: IExecuteFunctions, i: number): IDataObject {
	const source = this.getNodeParameter('source', i) as string;
	const body: IDataObject = {};
	if (source === 'program') {
		const value = this.getNodeParameter('program', i, '', { extractValue: true }) as string;
		const typed = splitProgramRef(value);
		const version = typed.version || (this.getNodeParameter('programVersion', i, '') as string);
		body.program = programRef(typed.name, version);
		const mode = this.getNodeParameter('inputsMode', i) as string;
		const inputs =
			mode === 'json'
				? parseJson.call(this, 'inputsJson', i)
				: (this.getNodeParameter('inputs.value', i, {}) as IDataObject);
		const clean = cleanInputs(inputs);
		if (Object.keys(clean).length > 0) body.inputs = clean;
	} else {
		body.url = this.getNodeParameter('url', i) as string;
		body.extract = parseJson.call(this, 'extract', i);
	}

	const options = this.getNodeParameter('runOptions', i, {}) as IDataObject;
	const jobOptions: IDataObject = {};
	if (options.maxTier) jobOptions.max_tier = options.maxTier;
	if (options.region) jobOptions.region = options.region;
	if (Object.keys(jobOptions).length > 0) body.options = jobOptions;
	if (options.session) body.session = options.session;
	if (options.strict !== undefined) body.policies = { strict: options.strict };
	if (options.dryRun) body.dry_run = true;
	if (options.tags) body.tags = splitList(options.tags as string);
	if (options.webhookUrl) body.webhook_url = options.webhookUrl;
	if (options.cacheMaxAge) body.cache = { max_age: options.cacheMaxAge };
	return body;
}

/** Key order does not change the digest: the same request always gives the same key. */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
	if (typeof value === 'object' && value !== null) {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
	}
	return JSON.stringify(value) ?? 'null';
}

/** A short, non-cryptographic digest (cyrb53); it only tells request bodies apart. */
function digest(text: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let k = 0; k < text.length; k++) {
		const c = text.charCodeAt(k);
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * One key per execution, node, item and request body. A retried node sends the same body and
 * gets the first job back; an AI agent calling the node as a tool several times in one execution
 * sends a different body each time and starts a job for each.
 */
function idempotencyKey(this: IExecuteFunctions, i: number, body: IDataObject): string {
	const options = this.getNodeParameter('runOptions', i, {}) as IDataObject;
	if (typeof options.idempotencyKey === 'string' && options.idempotencyKey !== '') {
		return options.idempotencyKey;
	}
	return `n8n:${this.getExecutionId()}:${this.getNode().id}:${i}:${digest(canonical(body))}`;
}

async function follow(this: IExecuteFunctions, job: Job, i: number): Promise<Job> {
	const timeout = this.getNodeParameter('timeout', i) as number;
	const { job: last, timedOut } = await waitForJob(
		job,
		async (sinceStatus, waitSeconds) =>
			kaabistApiRequest<Job>(this, 'GET', requestPath`/jobs/${job.id}`, {
				qs: { since_status: sinceStatus },
				waitSeconds,
			}),
		timeout * 1000,
	);
	if (timedOut) {
		throw new NodeOperationError(
			this.getNode(),
			`Job ${last.id} is still ${last.status} after ${timeout} s`,
			{
				itemIndex: i,
				description:
					'Raise the timeout, or turn off waiting and pick the job up later with the Wait operation or a Kaabist Trigger.',
			},
		);
	}
	if (last.status === 'failed' && (this.getNodeParameter('errorOnFailure', i) as boolean)) {
		const error = (last.error ?? {}) as IDataObject;
		throw new NodeOperationError(
			this.getNode(),
			`Job ${last.id} failed: ${String(error.message ?? error.code ?? 'no reason given')}`,
			{ itemIndex: i, description: typeof error.code === 'string' ? error.code : undefined },
		);
	}
	return last;
}

function shape(this: IExecuteFunctions, job: Job, i: number): IDataObject[] {
	const output = this.getNodeParameter('output', i, 'job') as string;
	if (output !== 'data' || job.status !== 'succeeded') return [job];
	const data = job.data;
	if (Array.isArray(data))
		return data.map((row) => (typeof row === 'object' ? row : { value: row }) as IDataObject);
	if (typeof data === 'object' && data !== null) return [data as IDataObject];
	return [{ data: data as IDataObject[keyof IDataObject] }];
}

async function binary(
	this: IExecuteFunctions,
	download: Download,
	fallbackName: string,
	i: number,
): Promise<INodeExecutionData> {
	const field = this.getNodeParameter('binaryPropertyName', i) as string;
	const data = await this.helpers.prepareBinaryData(
		download.body,
		download.fileName ?? fallbackName,
		download.contentType,
	);
	return {
		json: { file_name: data.fileName, mime_type: data.mimeType },
		binary: { [field]: data },
	};
}

export async function executeJob(
	this: IExecuteFunctions,
	operation: string,
	i: number,
): Promise<INodeExecutionData[]> {
	const items = (rows: IDataObject[]): INodeExecutionData[] =>
		rows.map((json) => ({ json, pairedItem: { item: i } }));
	const jobId = (): string => (this.getNodeParameter('jobId', i) as string).trim();

	switch (operation) {
		case 'run': {
			const wait = this.getNodeParameter('waitForCompletion', i) as boolean;
			const timeout = wait ? (this.getNodeParameter('timeout', i) as number) : 0;
			const body = jobBody.call(this, i);
			const created = await kaabistApiRequest<Job>(this, 'POST', requestPath`/jobs`, {
				body,
				headers: { 'Idempotency-Key': idempotencyKey.call(this, i, body) },
				waitSeconds: wait ? Math.max(1, Math.min(MAX_WAIT_SECONDS, timeout)) : undefined,
			});
			if (!wait) return items([created]);
			return items(shape.call(this, await follow.call(this, created, i), i));
		}
		case 'estimate': {
			const estimate = await kaabistApiRequest<IDataObject>(
				this,
				'POST',
				requestPath`/jobs/estimate`,
				{ body: jobBody.call(this, i) },
			);
			return items([estimate]);
		}
		case 'get': {
			const job = await kaabistApiRequest<Job>(this, 'GET', requestPath`/jobs/${jobId()}`);
			return items([job]);
		}
		case 'getAll': {
			const returnAll = this.getNodeParameter('returnAll', i) as boolean;
			const limit = returnAll ? undefined : (this.getNodeParameter('limit', i) as number);
			const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
			const qs: IDataObject = {};
			if (filters.status) qs.status = filters.status;
			if (filters.program) qs.program = filters.program;
			if (filters.tag) qs.tag = filters.tag;
			if (filters.createdAfter)
				qs.created_after = new Date(filters.createdAfter as string).toISOString();
			if (filters.createdBefore)
				qs.created_before = new Date(filters.createdBefore as string).toISOString();
			const jobs = await kaabistApiRequestAllItems<IDataObject>(
				this,
				requestPath`/jobs`,
				qs,
				limit,
			);
			return items(jobs);
		}
		case 'wait': {
			const job = await kaabistApiRequest<Job>(this, 'GET', requestPath`/jobs/${jobId()}`);
			return items(shape.call(this, await follow.call(this, job, i), i));
		}
		case 'provideInput': {
			const name = (this.getNodeParameter('inputName', i) as string).trim();
			if (name === '') {
				throw new NodeOperationError(this.getNode(), 'Input Name is empty', {
					itemIndex: i,
					description: "Use the name in the job's input_request.name.",
				});
			}
			const value = this.getNodeParameter('inputValue', i) as string;
			const job = await kaabistApiRequest<Job>(this, 'POST', requestPath`/jobs/${jobId()}/input`, {
				body: { values: { [name]: value } },
			});
			if (!(this.getNodeParameter('waitAfterInput', i) as boolean)) return items([job]);
			return items(shape.call(this, await follow.call(this, job, i), i));
		}
		case 'resume': {
			const action = this.getNodeParameter('resumeAction', i) as string;
			let body: IDataObject;
			if (action === 'apply') {
				body = {
					apply: (this.getNodeParameter('proposalId', i) as string).trim(),
					promote: this.getNodeParameter('promote', i) as boolean,
				};
			} else if (action === 'retry_from') {
				body = { retry_from: (this.getNodeParameter('checkpoint', i) as string).trim() };
			} else {
				body = { [action]: true };
			}
			const job = await kaabistApiRequest<Job>(this, 'POST', requestPath`/jobs/${jobId()}/resume`, {
				body,
			});
			if (!(this.getNodeParameter('waitAfterInput', i) as boolean)) return items([job]);
			return items(shape.call(this, await follow.call(this, job, i), i));
		}
		case 'cancel': {
			const job = await kaabistApiRequest<Job>(this, 'POST', requestPath`/jobs/${jobId()}/cancel`, {
				body: {},
			});
			return items([job]);
		}
		case 'delete': {
			const id = jobId();
			await kaabistApiRequest<undefined>(this, 'DELETE', requestPath`/jobs/${id}`);
			return items([{ id, deleted: true }]);
		}
		case 'downloadArtifact': {
			const name = (this.getNodeParameter('artifactName', i) as string).trim();
			const download = await kaabistDownload(this, requestPath`/jobs/${jobId()}/artifacts/${name}`);
			return [{ ...(await binary.call(this, download, name, i)), pairedItem: { item: i } }];
		}
		case 'getScreenshot': {
			const step = (this.getNodeParameter('step', i, '') as string).trim();
			const id = jobId();
			const download = await kaabistDownload(
				this,
				requestPath`/jobs/${id}/screenshot`,
				step === '' ? {} : { step },
			);
			return [{ ...(await binary.call(this, download, `${id}.jpg`, i)), pairedItem: { item: i } }];
		}
		default:
			throw new NodeOperationError(this.getNode(), `Unknown job operation "${operation}"`, {
				itemIndex: i,
			});
	}
}
