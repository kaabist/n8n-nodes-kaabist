// Kaabist Trigger: starts a workflow on Kaabist events.
//
// Activating the workflow registers a webhook endpoint for the chosen events (`POST /webhooks`,
// which needs a key with the admin scope) and keeps its signing secret in the node's static data;
// deactivating it deletes the endpoint. Every delivery's `Kaab-Signature` is checked against that
// secret over the raw body before the workflow runs.
import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, requestPath } from 'n8n-workflow';
import { SIGNATURE_HEADER, signatureProblem } from '../Kaabist/shared/signature';
import { apiError, kaabistApiRequest } from '../Kaabist/shared/transport';
import type { Job, WebhookEvent } from '../Kaabist/shared/types';

interface EndpointState {
	webhookId?: string;
	webhookSecret?: string;
}

interface WebhookObject extends IDataObject {
	id: string;
	url: string;
	events: string[];
	status: string;
}

interface WebhookWithSecret extends WebhookObject {
	secret: string;
}

/** Events whose `data.job` names a job the node can fetch. */
const JOB_EVENT = /^job\./;

function isNotFound(error: unknown): boolean {
	const httpCode = (error as { httpCode?: string }).httpCode;
	const status = (error as { response?: { status?: number } }).response?.status;
	return httpCode === '404' || status === 404;
}

function sameEvents(a: string[], b: string[]): boolean {
	return a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');
}

export class KaabistTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Kaabist Trigger',
		name: 'kaabistTrigger',
		icon: { light: 'file:../../icons/kaabist.svg', dark: 'file:../../icons/kaabist.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when a Kaabist job, schedule or program event happens',
		defaults: { name: 'Kaabist Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'kaabistApi', required: true }],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName:
					'Registering a webhook needs an API key with the admin scope. The endpoint is created when the workflow is activated and deleted when it is deactivated.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				default: ['job.succeeded'],
				options: [
					{
						name: 'Credits Low',
						value: 'credits.low',
						description: 'The organisation used 80 or 95 per cent of its allowance',
					},
					{
						name: 'Job Awaiting Input',
						value: 'job.awaiting_input',
						description: 'A job waits for a value, such as a 2FA code',
					},
					{
						name: 'Job Canceled',
						value: 'job.canceled',
					},
					{
						name: 'Job Failed',
						value: 'job.failed',
					},
					{
						name: 'Job Needs Attention',
						value: 'job.needs_attention',
						description: 'A job stopped at something a person has to solve',
					},
					{
						name: 'Job Succeeded',
						value: 'job.succeeded',
					},
					{
						name: 'Program Drift Detected',
						value: 'program.drift_detected',
						description: 'A field of a program stopped filling, or its canary failed',
					},
					{
						name: 'Proposal Created',
						value: 'proposal.created',
						description: 'Kaabist proposed a fix for a program',
					},
					{
						name: 'Schedule Changed',
						value: 'schedule.changed',
						description: 'A scheduled run found different data than the last one',
					},
					{
						name: 'Schedule Failing',
						value: 'schedule.failing',
						description: 'Five runs of a schedule in a row did not succeed',
					},
					{
						name: 'Session Expired',
						value: 'session.expired',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Fetch Job',
						name: 'fetchJob',
						type: 'boolean',
						default: true,
						description:
							'Whether to fetch the whole job for a job event, so its data and input request reach the workflow. The event itself only names the job.',
					},
					{
						displayName: 'Key Mode',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Both', value: 'both' },
							{ name: 'Live', value: 'live' },
							{ name: 'Test', value: 'test' },
						],
						default: 'both',
						description:
							"Which keys' events to receive: jobs run with a live key, a test key, or both",
					},
					{
						displayName: 'Program',
						name: 'program',
						type: 'string',
						default: '',
						placeholder: 'acme-report',
						description: 'Only trigger for events of this program. Leave empty for every program.',
					},
				],
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const state = this.getWorkflowStaticData('node') as EndpointState;
				if (state.webhookId === undefined) return false;
				const url = this.getNodeWebhookUrl('default');
				const events = this.getNodeParameter('events') as string[];
				let endpoint: WebhookObject;
				try {
					endpoint = await kaabistApiRequest<WebhookObject>(
						this,
						'GET',
						requestPath`/webhooks/${state.webhookId}`,
					);
				} catch (error) {
					if (!isNotFound(error)) throw apiError(this, error);
					this.logger.debug('Kaabist webhook endpoint is gone; registering a new one', {
						webhookId: state.webhookId,
					});
					delete state.webhookId;
					delete state.webhookSecret;
					return false;
				}
				if (
					endpoint.url === url &&
					endpoint.status === 'active' &&
					sameEvents(endpoint.events, events) &&
					state.webhookSecret !== undefined
				) {
					return true;
				}
				// Stale: another URL, other events, or switched off. Replace it.
				await kaabistApiRequest<undefined>(this, 'DELETE', requestPath`/webhooks/${endpoint.id}`);
				delete state.webhookId;
				delete state.webhookSecret;
				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default');
				if (url === undefined) {
					throw new NodeOperationError(this.getNode(), 'n8n has no webhook URL for this node');
				}
				const events = this.getNodeParameter('events') as string[];
				if (events.length === 0) {
					throw new NodeOperationError(this.getNode(), 'Choose at least one event');
				}
				const options = this.getNodeParameter('options', {}) as IDataObject;
				const workflow = this.getWorkflow();
				let endpoint: WebhookWithSecret;
				try {
					endpoint = await kaabistApiRequest<WebhookWithSecret>(
						this,
						'POST',
						requestPath`/webhooks`,
						{
							body: {
								url,
								events,
								mode: (options.mode as string | undefined) ?? 'both',
								format: 'standard',
								description: `n8n: ${workflow.name ?? workflow.id ?? 'workflow'}`.slice(0, 1000),
							},
						},
					);
				} catch (error) {
					throw apiError(this, error);
				}
				const state = this.getWorkflowStaticData('node') as EndpointState;
				state.webhookId = endpoint.id;
				state.webhookSecret = endpoint.secret;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const state = this.getWorkflowStaticData('node') as EndpointState;
				if (state.webhookId === undefined) return true;
				try {
					await kaabistApiRequest<undefined>(
						this,
						'DELETE',
						requestPath`/webhooks/${state.webhookId}`,
					);
				} catch (error) {
					if (!isNotFound(error)) throw apiError(this, error);
					this.logger.debug('Kaabist webhook endpoint was already deleted', {
						webhookId: state.webhookId,
					});
				}
				delete state.webhookId;
				delete state.webhookSecret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const request = this.getRequestObject();
		const response = this.getResponseObject();
		const state = this.getWorkflowStaticData('node') as EndpointState;

		if (state.webhookSecret === undefined) {
			response.status(401).json({ error: 'This endpoint has no signing secret yet' });
			return { noWebhookResponse: true };
		}
		if (!Buffer.isBuffer(request.rawBody)) await request.readRawBody();
		const header = request.headers[SIGNATURE_HEADER];
		const problem = signatureProblem(
			request.rawBody,
			Array.isArray(header) ? header.join(',') : header,
			state.webhookSecret,
		);
		if (problem !== null) {
			this.logger.warn(`Kaabist Trigger refused a delivery: ${problem}`);
			response.status(401).json({ error: problem });
			return { noWebhookResponse: true };
		}

		const event = JSON.parse(request.rawBody.toString('utf8')) as WebhookEvent;
		if (event.type === 'ping') return {};

		const options = this.getNodeParameter('options', {}) as IDataObject;
		const program = typeof options.program === 'string' ? options.program.trim() : '';
		if (program !== '') {
			const named = typeof event.data.program === 'string' ? event.data.program : '';
			if (named !== program && !named.startsWith(`${program}@`)) return {};
		}

		const output: IDataObject = { ...event };
		const jobId = event.data.job;
		if (options.fetchJob !== false && JOB_EVENT.test(event.type) && typeof jobId === 'string') {
			try {
				output.job = await kaabistApiRequest<Job>(this, 'GET', requestPath`/jobs/${jobId}`);
			} catch (error) {
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: `The event arrived, but job ${jobId} could not be fetched`,
				});
			}
		}
		return { workflowData: [this.helpers.returnJsonArray([output])] };
	}
}
