import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { isDevPreview, DEV_SESSION } from '$lib/server/devPreview';
import { devGithubPayload } from '$lib/server/devFixtures';

interface GitHubOrganization {
	login: string;
	avatar_url: string;
	description?: string;
}

interface GitHubRepository {
	name: string;
	html_url: string;
	language?: string;
	description?: string;
	stargazers_count: number;
	forks_count: number;
	open_issues_count: number;
	owner: {
		login: string;
		avatar_url: string;
		type: string;
	};
}

interface OrganizationProjects {
	organization: GitHubOrganization;
	repositories: GitHubRepository[];
}

interface GitHubProject {
	id: string;
	number: number;
	title: string;
	url: string;
	shortDescription?: string;
	public: boolean;
	closed: boolean;
	ownerType: string;
	ownerLogin: string;
	ownerAvatarUrl?: string;
	updatedAt: string;
}

interface GitHubPullRequest {
	id: string;
	number: number;
	title: string;
	url: string;
	state: string;
	createdAt: string;
	updatedAt: string;
	author?: {
		login: string;
		avatarUrl?: string;
	};
	repository: {
		name: string;
		owner: {
			login: string;
		};
	};
	isDraft: boolean;
}

interface CopilotMetric {
	date: string;
	total_active_users: number;
	total_engaged_users: number;
	copilot_ide_code_completions?: {
		total_engaged_users: number;
		languages?: { name: string; total_engaged_users: number; }[];
		editors?: {
			name: string;
			total_engaged_users: number;
			models?: {
				name: string;
				is_custom_model: boolean;
				total_engaged_users: number;
				languages?: {
					name: string;
					total_engaged_users: number;
					total_code_suggestions?: number;
					total_code_acceptances?: number;
					total_code_lines_suggested?: number;
					total_code_lines_accepted?: number;
				}[];
			}[];
		}[];
	};
	copilot_ide_chat?: {
		total_engaged_users: number;
		editors?: {
			name: string;
			total_engaged_users: number;
			models?: {
				name: string;
				total_engaged_users: number;
				total_chats: number;
				total_chat_insertion_events: number;
				total_chat_copy_events: number;
			}[];
		}[];
	};
	copilot_dotcom_chat?: {
		total_engaged_users: number;
		models?: {
			name: string;
			total_engaged_users: number;
			total_chats: number;
		}[];
	};
}

interface OrganizationMetrics {
	organization: string;
	metrics: CopilotMetric[];
	error?: string;
}

interface ExtendedSession {
	user?: {
		name?: string | null;
		email?: string | null;
		image?: string | null;
		login?: string;
	};
	accessToken?: string;
	error?: string;
}

// GitHub data payload cached in KV (everything the page needs except `user`)
interface GithubData {
	githubProjects: GitHubRepository[];
	organizationProjects: OrganizationProjects[];
	allGithubProjects: GitHubProject[];
	assignedPRs: GitHubPullRequest[];
	createdPRs: GitHubPullRequest[];
	reviewRequestedPRs: GitHubPullRequest[];
	/** Open PRs across every org the user belongs to, whoever opened them. */
	organizationPRs: GitHubPullRequest[];
	/** The orgs themselves, so the PR widget can offer them as a filter. */
	githubOrganizations: GitHubOrganization[];
	copilotMetrics: OrganizationMetrics[];
}

interface CachedGithubData {
	data: GithubData;
	timestamp: number;
}

// Serve from cache within this window to avoid hammering the GitHub API
// (especially the search API: 30 requests/min, 3 used per dashboard load)
const GITHUB_CACHE_FRESH_MS = 3 * 60 * 1000;
/** How many orgs fit in one PR search before the query string gets too long. */
const MAX_ORGS_IN_PR_QUERY = 10;
// Keep stale copies around as a fallback when GitHub rate-limits us
const GITHUB_FETCH_TIMEOUT_MS = 12_000;
const GITHUB_CACHE_TTL_SECONDS = 24 * 60 * 60;

/**
 * When the payload hasn't changed we skip the KV write (writes are the scarce
 * free-tier resource), which means `cached.timestamp` only advances when the
 * data itself changes — so for a user whose GitHub data is stable, every single
 * load fell outside the fresh window and re-ran the whole fan-out, defeating
 * the cache exactly when it was cheapest to serve. Track "last verified" in the
 * isolate instead: same effect as re-stamping, no KV write. Same trick the
 * /api/cloudflare and /api/crypto proxies already use.
 */
const lastVerifiedAt = new Map<string, number>();
const MAX_VERIFIED_ENTRIES = 500;

function markVerified(cacheKey: string) {
  if (lastVerifiedAt.size >= MAX_VERIFIED_ENTRIES) lastVerifiedAt.clear();
  lastVerifiedAt.set(cacheKey, Date.now());
}

function isFresh(cacheKey: string, cached: CachedGithubData | null): boolean {
  if (!cached) return false;
  const freshestKnown = Math.max(cached.timestamp, lastVerifiedAt.get(cacheKey) ?? 0);
  return Date.now() - freshestKnown < GITHUB_CACHE_FRESH_MS;
}

export const load: PageServerLoad = async ({ locals, fetch: eventFetch, platform, url, cookies }) => {
	// Every GitHub call below gets a deadline. A hung GitHub then fails the
	// request and the stale-cache path serves the page, instead of the whole
	// dashboard load waiting on it.
	const fetch: typeof eventFetch = (input, init) =>
		eventFetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(GITHUB_FETCH_TIMEOUT_MS) });

	// Dev preview short-circuits the whole GitHub fan-out: there is no real
	// access token behind the fake session, so every call would 401.
	if (isDevPreview({ url, cookies })) {
		return { user: DEV_SESSION.user, ...devGithubPayload() };
	}

	const session = await locals.auth() as ExtendedSession | null;

	if (!session?.user) {
		throw redirect(303, '/signin');
	}

	const kv = platform?.env?.DASHBOARD_KV;
	const cacheKey = `github-data:${session.user.login ?? session.user.email ?? 'unknown'}`;

	let cached: CachedGithubData | null = null;
	if (kv) {
		try {
			const raw = await kv.get(cacheKey);
			if (raw) cached = JSON.parse(raw) as CachedGithubData;
		} catch {
			// unreadable cache — ignore
		}
	}

	// Fresh enough? Skip the GitHub API entirely.
	if (cached && isFresh(cacheKey, cached)) {
		return { user: session.user, ...cached.data };
	}

	// Set true by any helper that sees a GitHub rate-limit response; when it
	// happens we serve the stale cache instead of half-empty widgets.
	let rateLimited = false;

	function noteRateLimit(status: number) {
		if (status === 403 || status === 429) {
			rateLimited = true;
		}
	}

	// Set when GitHub errors (5xx) or times out on part of the load. That part
	// keeps its last good copy: a failed request is not an empty list.
	let partFailed = false;

	function lastGood<T>(previous: T | undefined, empty: T): T {
		partFailed = true;
		return previous ?? empty;
	}

	try {
		// Get the user's access token from the session
		const accessToken = session.accessToken;

		if (!accessToken || session.error) {
			console.error('[ERROR] No access token or token error:', session.error || 'missing token');
			return {
				user: session.user,
				githubProjects: [],
				organizationProjects: [],
				allGithubProjects: [],
				assignedPRs: [],
				createdPRs: [],
				reviewRequestedPRs: [],
				organizationPRs: [],
				githubOrganizations: [],
				copilotMetrics: [],
				tokenError: true
			};
		}

		const headers = {
			Accept: 'application/vnd.github.v3+json',
			Authorization: `token ${accessToken}`,
			'User-Agent': 'Dashboard-App'
		};

		// ── Helper: parse a PR search response into GitHubPullRequest[] ──
		function parsePRItems(items: Record<string, unknown>[]): GitHubPullRequest[] {
			const prs: GitHubPullRequest[] = [];
			for (const item of items) {
				const repoUrl = item.repository_url as string | undefined;
				const repoMatch = repoUrl?.match(/\/repos\/([^/]+)\/([^/]+)$/);
				if (repoMatch) {
					const user = item.user as Record<string, unknown> | undefined;
					prs.push({
						id: item.node_id as string,
						number: item.number as number,
						title: item.title as string,
						url: item.html_url as string,
						state: (item.state as string).toUpperCase(),
						createdAt: item.created_at as string,
						updatedAt: item.updated_at as string,
						author: user ? {
							login: user.login as string,
							avatarUrl: user.avatar_url as string | undefined
						} : undefined,
						repository: {
							name: repoMatch[2],
							owner: { login: repoMatch[1] }
						},
						isDraft: (item.draft as boolean) || false
					});
				}
			}
			return prs;
		}

		// ── Helper: fetch a single PR search query ──
		async function fetchPRSearch(query: string, previous?: GitHubPullRequest[]): Promise<GitHubPullRequest[]> {
			try {
				const res = await fetch(
					`https://api.github.com/search/issues?q=${encodeURIComponent(query)}&sort=updated&order=desc&per_page=100`,
					{
						headers: {
							'Authorization': `Bearer ${accessToken}`,
							'Accept': 'application/vnd.github.v3+json',
							'User-Agent': 'Dashboard-App'
						}
					}
				);
				if (res.ok) {
					const result = await res.json();
					return parsePRItems(result.items || []);
				}
				noteRateLimit(res.status);
				console.error('[ERROR] PR search failed:', res.status);
				if (res.status >= 500) return lastGood(previous, []);
			} catch (error) {
				console.error('[ERROR] PR search error:', error);
				return lastGood(previous, []);
			}
			return [];
		}

		// ── Helper: fetch Copilot metrics for one org ──
		async function fetchCopilotMetricsForOrg(orgName: string): Promise<OrganizationMetrics | null> {
			try {
				const sinceDate = new Date();
				sinceDate.setDate(sinceDate.getDate() - 28);
				const sinceDateStr = sinceDate.toISOString().split('T')[0];

				const metricsResponse = await fetch(
					`https://api.github.com/orgs/${orgName}/copilot/metrics?since=${sinceDateStr}`,
					{
						headers: {
							'Authorization': `Bearer ${accessToken}`,
							'Accept': 'application/vnd.github+json',
							'X-GitHub-Api-Version': '2022-11-28',
							'User-Agent': 'Dashboard-App'
						}
					}
				);

				if (metricsResponse.ok) {
					const metrics: CopilotMetric[] = await metricsResponse.json();
					return { organization: orgName, metrics };
				} else if (metricsResponse.status === 403) {
					return { organization: orgName, metrics: [], error: 'No permission to view Copilot metrics' };
				} else if (metricsResponse.status === 422) {
					return { organization: orgName, metrics: [], error: 'Copilot Metrics API is disabled for this organization' };
				}
				// 404 = not enabled → skip
				if (metricsResponse.status < 500) return null;
			} catch (error) {
				console.error(`[ERROR] Copilot metrics error for ${orgName}:`, error);
			}
			return lastGood(cached?.data.copilotMetrics?.find((m) => m.organization === orgName), null);
		}

		// ── Helper: fetch GraphQL projects ──
		async function fetchGraphQLProjects(): Promise<GitHubProject[]> {
			const projectsQuery = `
				query {
					viewer {
						projectsV2(first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) {
							nodes {
								id
								number
								title
								url
								shortDescription
								public
								closed
								updatedAt
								owner {
									... on User { login avatarUrl }
									... on Organization { login avatarUrl }
								}
							}
						}
						organizations(first: 50) {
							nodes {
								login
								projectsV2(first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) {
									nodes {
										id
										number
										title
										url
										shortDescription
										public
										closed
										updatedAt
										owner {
											... on Organization { login avatarUrl }
										}
									}
								}
							}
						}
					}
				}
			`;

			try {
				const graphqlResponse = await fetch('https://api.github.com/graphql', {
					method: 'POST',
					headers: {
						'Authorization': `Bearer ${accessToken}`,
						'Content-Type': 'application/json',
						'User-Agent': 'Dashboard-App'
					},
					body: JSON.stringify({ query: projectsQuery })
				});

				if (!graphqlResponse.ok) {
					const errorText = await graphqlResponse.text();
					console.error('[ERROR] GraphQL Response not OK:', graphqlResponse.status, errorText);
					return graphqlResponse.status >= 500 ? lastGood(cached?.data.allGithubProjects, []) : [];
				}

				const result = await graphqlResponse.json();
				if (result.errors) {
					console.error('GraphQL Errors:', result.errors);
				}
				// Partial errors (one org refusing) still carry data. No viewer
				// at all means the query itself failed, though the status is 200.
				if (!result.data?.viewer) return lastGood(cached?.data.allGithubProjects, []);

				const projects: GitHubProject[] = [];

				// Extract user's personal projects
				if (result.data?.viewer?.projectsV2?.nodes) {
					for (const project of result.data.viewer.projectsV2.nodes) {
						projects.push({
							id: project.id,
							number: project.number,
							title: project.title,
							url: project.url,
							shortDescription: project.shortDescription,
							public: project.public,
							closed: project.closed,
							ownerType: 'User',
							ownerLogin: project.owner?.login || 'Unknown',
							ownerAvatarUrl: project.owner?.avatarUrl,
							updatedAt: project.updatedAt
						});
					}
				}

				// Extract organization projects
				if (result.data?.viewer?.organizations?.nodes) {
					for (const org of result.data.viewer.organizations.nodes) {
						if (org.projectsV2?.nodes) {
							for (const project of org.projectsV2.nodes) {
								projects.push({
									id: project.id,
									number: project.number,
									title: project.title,
									url: project.url,
									shortDescription: project.shortDescription,
									public: project.public,
									closed: project.closed,
									ownerType: 'Organization',
									ownerLogin: project.owner?.login || org.login,
									ownerAvatarUrl: project.owner?.avatarUrl,
									updatedAt: project.updatedAt
								});
							}
						}
					}
				}

				// Each projectsV2 connection is ordered UPDATED_AT DESC on its own, but the
				// personal list and every org list are concatenated above, so the merged
				// array is grouped by owner rather than sorted. Re-sort the whole set so the
				// widget shows the most recently updated project first, regardless of owner.
				projects.sort((a, b) => {
					const aTime = Date.parse(a.updatedAt);
					const bTime = Date.parse(b.updatedAt);
					// Missing/unparseable timestamps sort last instead of poisoning the order.
					if (Number.isNaN(aTime) && Number.isNaN(bTime)) return 0;
					if (Number.isNaN(aTime)) return 1;
					if (Number.isNaN(bTime)) return -1;
					return bTime - aTime;
				});

				return projects;
			} catch (error) {
				console.error('[ERROR] Failed to fetch GitHub Projects:', error);
				return lastGood(cached?.data.allGithubProjects, []);
			}
		}

		// ── 1) Kick off the org list fetch (needed before org repos & copilot) ──
		const orgsResponse = await fetch('https://api.github.com/user/orgs', { headers });

		// Check if token is valid - if first API call returns 401, token is expired/invalid
		if (orgsResponse.status === 401) {
			console.error('[ERROR] GitHub token is invalid/expired (401 from /user/orgs)');
			return {
				user: session.user,
				githubProjects: [],
				organizationProjects: [],
				allGithubProjects: [],
				assignedPRs: [],
				createdPRs: [],
				reviewRequestedPRs: [],
				organizationPRs: [],
				githubOrganizations: [],
				copilotMetrics: [],
				tokenError: true
			};
		}

		let organizations: GitHubOrganization[] = [];
		if (orgsResponse.ok) {
			organizations = await orgsResponse.json();
		} else {
			noteRateLimit(orgsResponse.status);
			if (orgsResponse.status >= 500) {
				organizations = lastGood(cached?.data.githubOrganizations, []);
			}
		}

		// ── 2) Fire ALL independent fetches in parallel ──
		const [
			orgReposResults,
			userReposResponse,
			allGithubProjects,
			assignedPRs,
			createdPRs,
			reviewRequestedPRs,
			organizationPRs,
			copilotMetricsResults
		] = await Promise.all([
			// Org repos (parallel per org)
			Promise.all(
				organizations.map(async (org): Promise<OrganizationProjects> => {
					const previous = cached?.data.organizationProjects?.find(
						(p) => p.organization.login === org.login
					)?.repositories;
					try {
						const reposResponse = await fetch(
							`https://api.github.com/orgs/${org.login}/repos?sort=updated&per_page=20`,
							{ headers }
						);
						if (reposResponse.ok) {
							const repositories: GitHubRepository[] = await reposResponse.json();
							return { organization: org, repositories };
						}
						if (reposResponse.status >= 500) {
							return { organization: org, repositories: lastGood(previous, []) };
						}
					} catch (error) {
						console.error(`Failed to fetch repos for org ${org.login}:`, error);
						return { organization: org, repositories: lastGood(previous, []) };
					}
					return { organization: org, repositories: [] };
				})
			),

			// User repos
			fetch('https://api.github.com/user/repos?sort=updated&per_page=10', { headers }).catch(
				() => new Response(null, { status: 504 })
			),

			// GraphQL projects
			fetchGraphQLProjects(),

			// PR searches (all four in parallel)
			fetchPRSearch('type:pr state:open assignee:@me', cached?.data.assignedPRs),
			fetchPRSearch('type:pr state:open author:@me', cached?.data.createdPRs),
			fetchPRSearch('type:pr state:open review-requested:@me', cached?.data.reviewRequestedPRs),

			// Every org's open PRs in ONE query: repeated `org:` qualifiers are
			// OR'd by GitHub search. One request per load instead of one per
			// org matters here — the search API allows 30/min and a dashboard
			// load already spends several. The org list is capped because the
			// query string has a length limit; orgs are ordered as GitHub
			// returns them, so the cap is stable rather than arbitrary.
			organizations.length
				? fetchPRSearch(
						`type:pr state:open ${organizations
							.slice(0, MAX_ORGS_IN_PR_QUERY)
							.map((o) => `org:${o.login}`)
							.join(' ')}`,
						cached?.data.organizationPRs
					)
				: Promise.resolve([] as GitHubPullRequest[]),

			// Copilot metrics (parallel per org)
			Promise.all(organizations.map(org => fetchCopilotMetricsForOrg(org.login)))
		]);

		// ── 3) Resolve simple results ──
		const organizationProjects: OrganizationProjects[] = orgReposResults;

		let githubProjects: GitHubRepository[] = [];
		if (userReposResponse.ok) {
			githubProjects = await userReposResponse.json();
		} else {
			noteRateLimit(userReposResponse.status);
			if (userReposResponse.status >= 500) {
				githubProjects = lastGood(cached?.data.githubProjects, []);
			}
		}

		const copilotMetrics: OrganizationMetrics[] = copilotMetricsResults.filter(
			(m): m is OrganizationMetrics => m !== null
		);

		// Rate-limited mid-fetch? A stale cache beats half-empty widgets.
		if (rateLimited && cached) {
			console.warn('[WARN] GitHub rate limit hit — serving cached dashboard data');
			return { user: session.user, ...cached.data };
		}

		const data: GithubData = {
			githubProjects,
			organizationProjects,
			allGithubProjects,
			assignedPRs,
			createdPRs,
			reviewRequestedPRs,
			organizationPRs,
			githubOrganizations: organizations,
			copilotMetrics
		};

		// We just talked to GitHub, so this payload is good for a fresh window
		// whether or not it differs from what's in KV.
		markVerified(cacheKey);

		// Only write the cache when the payload actually changed. An open tab
		// re-fetches GitHub on a cadence (invalidateAll every 5 min); if the data
		// is identical, rewriting KV just burns a scarce free-tier write
		// (1,000/day account-wide). See planning/kv-write-amplification.md.
		// With nothing cached, a failed part is an empty stand-in: don't keep it,
		// so the next load asks GitHub again.
		const incomplete = partFailed && !cached;
		if (kv && !rateLimited && !incomplete && JSON.stringify(cached?.data) !== JSON.stringify(data)) {
			try {
				await kv.put(
					cacheKey,
					JSON.stringify({ data, timestamp: Date.now() } satisfies CachedGithubData),
					{ expirationTtl: GITHUB_CACHE_TTL_SECONDS }
				);
			} catch {
				// cache write failure is non-fatal
			}
		}

		return { user: session.user, ...data };
	} catch (error) {
		console.error('Failed to fetch GitHub data:', error);
	}

	// Total failure — fall back to the stale cache if we have one
	if (cached) {
		console.warn('[WARN] GitHub fetch failed — serving cached dashboard data');
		return { user: session.user, ...cached.data };
	}

	return {
		user: session?.user || null,
		githubProjects: [],
		organizationProjects: [],
		allGithubProjects: [],
		assignedPRs: [],
		createdPRs: [],
		reviewRequestedPRs: [],
		organizationPRs: [],
		githubOrganizations: [],
		copilotMetrics: []
	};
};
