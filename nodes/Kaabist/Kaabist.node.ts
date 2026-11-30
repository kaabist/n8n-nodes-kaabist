// Kaabist: run web automation programs from a workflow and act on the jobs they start.
//
// Programmatic rather than declarative: waiting for a job is a chain of long-polls that depends on
// each answer, artifacts and screenshots come behind a presigned redirect the key must not follow,
// and a program's inputs are read from its version's definition.
import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { getProgramInputs, searchPrograms } from './methods';
import { executeJob, jobDescription } from './resources/job';
import { executeProgram, programDescription } from './resources/program';
import { executeProposal, proposalDescription } from './resources/proposal';
import { apiError } from './shared/transport';

export class Kaabist implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Kaabist',
		name: 'kaabist',
		icon: { light: 'file:../../icons/kaabist.svg', dark: 'file:../../icons/kaabist.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Run web automation programs that keep working when sites change, and act on their jobs',
		defaults: { name: 'Kaabist' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'kaabistApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Job', value: 'job' },
					{ name: 'Program', value: 'program' },
					{ name: 'Proposal', value: 'proposal' },
				],
				default: 'job',
			},
			...jobDescription,
			...programDescription,
			...proposalDescription,
		],
	};

	methods = {
		listSearch: { searchPrograms },
		resourceMapping: { getProgramInputs },
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				if (resource === 'job') {
					returnData.push(...(await executeJob.call(this, operation, i)));
				} else if (resource === 'program') {
					returnData.push(...(await executeProgram.call(this, operation, i)));
				} else if (resource === 'proposal') {
					returnData.push(...(await executeProposal.call(this, operation, i)));
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown resource "${resource}"`, {
						itemIndex: i,
					});
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw apiError(this, error, i);
			}
		}

		return [returnData];
	}
}
