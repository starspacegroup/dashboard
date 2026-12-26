export interface Widget {
	id: string;
	type: 'weather' | 'traffic' | 'calendar' | 'github' | 'organization-projects' | 'github-projects' | 'github-pull-requests' | 'data-table' | 'lotsa' |'copilot-usage' | 'crypto' | 'google-analytics' | 'cloudflare' | 'nebulakit' | 'spotify' | 'internet-health' | 'spacetime-clock' | 'stats-summary';
	title: string;
	section: number; // Which section this widget belongs to
	order: number; // Order within the section
	size: {
		width: number;
		height: number;
	};
	collapsed?: boolean;
	config?: WidgetConfig; // Widget-specific configuration
}

export interface WidgetConfig {
	location?: {
		name: string;
		state: string;
		country: string;
		lat: number;
		lon: number;
		displayName: string;
		timezone?: string; // IANA timezone string (e.g., "America/New_York")
		timezoneOffset?: number; // Offset from UTC in seconds
	};
	temperatureUnit?: 'celsius' | 'fahrenheit';
	crypto?: {
		coinId: string; // CoinGecko coin ID (e.g., 'bitcoin')
		vsCurrency: string; // Target currency (e.g., 'usd')
		days: number; // Chart timeframe in days (1, 7, 30, 90, 365)
		coinName?: string;
		coinSymbol?: string;
	};
	analytics?: {
		propertyId: string; // GA4 property ID (numeric)
		propertyName?: string; // Friendly name of the selected property
		metrics: string[]; // Selected metric names
		days: number; // Date range in days (7, 14, 30, 90)
		refreshToken?: string; // Google OAuth refresh token
	};
	pullRequests?: {
		/** Which query the list draws from. */
		scope?: 'assigned' | 'created' | 'review-requested' | 'organizations' | 'all';
		/** Owner login to narrow to, or '' for every owner in scope. */
		owner?: string;
		/** "owner/name" to narrow to, or '' for every repo in scope. */
		repo?: string;
		/** Author login to narrow to, or '' for anyone. */
		author?: string;
		/** Draft state: everything, ready-for-review only, or drafts only. */
		draft?: 'any' | 'ready' | 'draft';
		/** Free-text match against title, repo and number. */
		search?: string;
		sort?: 'updated' | 'created' | 'oldest' | 'title';
		/** Rows per page. */
		pageSize?: number;
	};
	cloudflare?: {
		credentialId?: string; // Which saved API key (cloudflareCredentials) this widget uses; unset → first/default key
		accountId?: string; // Selected Cloudflare account tag
		accountName?: string; // Friendly account name
		view?: 'overview' | 'domains' | 'pages' | 'workers' | 'storage' | 'vitals'; // Active tab
		storageKind?: 'kv' | 'r2' | 'd1' | 'queues' | 'do'; // Active storage sub-tab
		zoneId?: string; // Last-viewed zone in the Domains tab
		days?: number; // Analytics window in days (1, 7, 14, 30)
		plan?: 'free' | 'paid'; // Which limit tier drives the usage meters
	};
	statsSummary?: {
		days?: number; // Window in days (1, 7, 30)
		sort?: 'traffic' | 'trending' | 'name';
	};
	nebulakit?: {
		siteId?: string; // Which saved NebulaKit site (nebulakitSites) this widget shows; '' = explicitly none
		view?: 'overview' | 'traffic' | 'audience' | 'usage'; // Active tab
		days?: number; // Traffic window in days (1, 7, 30, 90 — what the site's own /admin offers)
	};
}

export interface Section {
	id: number;
	gridColumn: number; // Starting column (1-based)
	gridColumnSpan: number; // Number of columns to span (1-3)
	gridRow: number; // Starting row (1-based, auto-calculated)
	title?: string; // Optional section title
}

export interface DragState {
	isDragging: boolean;
	widgetId: string | null;
	startX: number;
	startY: number;
	offsetX: number;
	offsetY: number;
}
