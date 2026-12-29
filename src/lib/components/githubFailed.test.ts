import { describe, expect, it } from 'vitest';
import GithubWidget from './GithubWidget.svelte';
import GithubProjectsWidget from './GithubProjectsWidget.svelte';
import OrganizationProjectsWidget from './OrganizationProjectsWidget.svelte';
import GithubPullRequestsWidget from './GithubPullRequestsWidget.svelte';

const html = (component: unknown, props: Record<string, unknown>): string =>
	(component as { render: (p: unknown) => { html: string } }).render(props).html;

describe('GitHub widgets when GitHub could not be asked', () => {
	const org = { organization: { login: 'acme', avatar_url: '' }, repositories: [] };
	const cases: [string, unknown, Record<string, unknown>, unknown, string][] = [
		['repositories', GithubWidget, {}, true, 'No personal repositories'],
		['projects', GithubProjectsWidget, { isLoggedIn: true }, true, 'No GitHub Projects'],
		['organizations', OrganizationProjectsWidget, {}, ['orgs'], 'No organization projects'],
		[
			"one organization's repositories",
			OrganizationProjectsWidget,
			{ organizationProjects: [org] },
			['org:acme'],
			'No repositories found'
		],
		['pull requests', GithubPullRequestsWidget, { isLoggedIn: true }, ['assigned'], 'No pull requests']
	];

	it.each(cases)('says so for %s instead of claiming there are none', (_, component, props, failed, none) => {
		expect(html(component, props)).toContain(none);
		const broken = html(component, { ...props, failed });
		expect(broken).toContain('load');
		expect(broken).toContain('from GitHub');
		expect(broken).not.toContain(none);
	});
});
