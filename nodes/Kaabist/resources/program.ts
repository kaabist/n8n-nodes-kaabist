import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError, requestPath } from 'n8n-workflow';
import { kaabistApiRequest, kaabistApiRequestAllItems } from '../shared/transport';

const forProgram = (operation: string[]) => ({ show: { resource: ['program'], operation } });

export const programDescription: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['program'] } },
		options: [
			{ name: 'Get', value: 'get', description: 'Get a program', action: 'Get a program' },
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'Get many programs',
				action: 'Get many programs',
			},
		],
		default: 'get',
	},
	{
		displayName: 'Program',
		name: 'program',
		type: 'resourceLocator',
		required: true,
		default: { mode: 'list', value: '' },
		displayOptions: forProgram(['get']),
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
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		displayOptions: forProgram(['getAll']),
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		displayOptions: { show: { resource: ['program'], operation: ['getAll'], returnAll: [false] } },
		description: 'Max number of results to return',
	},
];

export async function executeProgram(
	this: IExecuteFunctions,
	operation: string,
	i: number,
): Promise<INodeExecutionData[]> {
	const items = (rows: IDataObject[]): INodeExecutionData[] =>
		rows.map((json) => ({ json, pairedItem: { item: i } }));

	switch (operation) {
		case 'get': {
			const name = this.getNodeParameter('program', i, '', { extractValue: true }) as string;
			const program = await kaabistApiRequest<IDataObject>(
				this,
				'GET',
				requestPath`/programs/${name.trim()}`,
			);
			return items([program]);
		}
		case 'getAll': {
			const returnAll = this.getNodeParameter('returnAll', i) as boolean;
			const limit = returnAll ? undefined : (this.getNodeParameter('limit', i) as number);
			return items(
				await kaabistApiRequestAllItems<IDataObject>(this, requestPath`/programs`, {}, limit),
			);
		}
		default:
			throw new NodeOperationError(this.getNode(), `Unknown program operation "${operation}"`, {
				itemIndex: i,
			});
	}
}
