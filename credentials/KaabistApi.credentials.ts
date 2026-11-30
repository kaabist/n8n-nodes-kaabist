import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class KaabistApi implements ICredentialType {
	name = 'kaabistApi';

	displayName = 'Kaabist API';

	icon: Icon = { light: 'file:../icons/kaabist.svg', dark: 'file:../icons/kaabist.dark.svg' };

	documentationUrl = 'https://docs.kaab.ist/guides/n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'sk_live_...',
			description:
				'A key from the Kaabist panel (Settings → API keys). A test key (sk_test_…) runs jobs in test mode. The Kaabist Trigger node registers a webhook, which needs a key with the admin scope.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.kaab.ist/v1',
			description: 'Change only for a self-hosted or staging Kaabist API',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/org',
			method: 'GET',
		},
	};
}
