// Proposals are the fixes Kaabist suggests when a site changed under a program: a new locator,
// a parser setting. Approving one from a workflow lets a person decide in Slack or email instead of
// the panel.
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError, requestPath } from 'n8n-workflow';
import { kaabistApiRequest, kaabistApiRequestAllItems } from '../shared/transport';

const forProposal = (operation: string[]) => ({ show: { resource: ['proposal'], operation } });

export const proposalDescription: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['proposal'] } },
		options: [
			{
				name: 'Approve',
				value: 'approve',
				description: 'Approve a proposed fix',
				action: 'Approve a proposal',
			},
			{ name: 'Get', value: 'get', description: 'Get a proposal', action: 'Get a proposal' },
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'Get many proposals',
				action: 'Get many proposals',
			},
			{
				name: 'Reject',
				value: 'reject',
				description: 'Reject a proposed fix',
				action: 'Reject a proposal',
			},
		],
		default: 'getAll',
	},
	{
		displayName: 'Proposal ID',
		name: 'proposalId',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'prp_01J9...',
		displayOptions: forProposal(['get', 'approve', 'reject']),
	},
	{
		displayName: 'Options',
		name: 'approveOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: forProposal(['approve']),
		options: [
			{
				displayName: 'Notes',
				name: 'notes',
				type: 'string',
				default: '',
			},
			{
				displayName: 'Promote',
				name: 'promote',
				type: 'boolean',
				default: false,
				description:
					'Whether to publish the fix as a new version of the program. The production alias does not move.',
			},
			{
				displayName: 'Remember for Site',
				name: 'rememberSite',
				type: 'boolean',
				default: false,
				description: 'Whether to apply the same fix to other programs on this site',
			},
		],
	},
	{
		displayName: 'Reason',
		name: 'reason',
		type: 'string',
		default: '',
		displayOptions: forProposal(['reject']),
	},
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		displayOptions: forProposal(['getAll']),
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		displayOptions: { show: { resource: ['proposal'], operation: ['getAll'], returnAll: [false] } },
		description: 'Max number of results to return',
	},
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: forProposal(['getAll']),
		options: [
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
					{ name: 'Approved', value: 'approved' },
					{ name: 'Expired', value: 'expired' },
					{ name: 'Pending', value: 'pending' },
					{ name: 'Rejected', value: 'rejected' },
				],
				default: 'pending',
			},
		],
	},
];

export async function executeProposal(
	this: IExecuteFunctions,
	operation: string,
	i: number,
): Promise<INodeExecutionData[]> {
	const items = (rows: IDataObject[]): INodeExecutionData[] =>
		rows.map((json) => ({ json, pairedItem: { item: i } }));
	const proposalId = (): string => (this.getNodeParameter('proposalId', i) as string).trim();

	switch (operation) {
		case 'get':
			return items([
				await kaabistApiRequest<IDataObject>(this, 'GET', requestPath`/proposals/${proposalId()}`),
			]);
		case 'getAll': {
			const returnAll = this.getNodeParameter('returnAll', i) as boolean;
			const limit = returnAll ? undefined : (this.getNodeParameter('limit', i) as number);
			const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
			const qs: IDataObject = {};
			if (filters.status) qs.status = filters.status;
			if (filters.program) qs.program = filters.program;
			return items(
				await kaabistApiRequestAllItems<IDataObject>(this, requestPath`/proposals`, qs, limit),
			);
		}
		case 'approve': {
			const options = this.getNodeParameter('approveOptions', i, {}) as IDataObject;
			const body: IDataObject = {
				promote: options.promote === true,
				remember: options.rememberSite === true ? 'site' : 'none',
			};
			if (typeof options.notes === 'string' && options.notes !== '') body.notes = options.notes;
			return items([
				await kaabistApiRequest<IDataObject>(
					this,
					'POST',
					requestPath`/proposals/${proposalId()}/approve`,
					{ body },
				),
			]);
		}
		case 'reject': {
			const reason = (this.getNodeParameter('reason', i, '') as string).trim();
			return items([
				await kaabistApiRequest<IDataObject>(
					this,
					'POST',
					requestPath`/proposals/${proposalId()}/reject`,
					{ body: reason === '' ? {} : { reason } },
				),
			]);
		}
		default:
			throw new NodeOperationError(this.getNode(), `Unknown proposal operation "${operation}"`, {
				itemIndex: i,
			});
	}
}
