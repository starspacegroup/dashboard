<!--
	GitHub closed the Copilot metrics API this widget read
	(`/orgs/{org}/copilot/metrics`) on 2026-04-02. Its replacement returns
	downloadable reports in a different shape; see ROADMAP.md.
-->
<div class="copilot-usage-widget">
	<p class="state">Copilot usage is not available.</p>
	<p class="muted">
		GitHub closed the service that this widget read on April 2, 2026. The dashboard cannot read the
		new usage reports yet.
	</p>
	<a
		href="https://github.blog/changelog/2026-01-29-closing-down-notice-of-legacy-copilot-metrics-apis/"
		target="_blank"
		rel="noopener noreferrer">GitHub's notice</a
	>
</div>

<style>
	.copilot-usage-widget {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		height: 100%;
		min-height: 200px;
		padding: 1rem;
		text-align: center;
	}

	.state {
		margin: 0;
		color: var(--text-primary);
		font-weight: 600;
	}

	.muted {
		margin: 0;
		color: var(--text-secondary);
		font-size: 0.875rem;
	}

	a {
		color: var(--primary-color);
		font-size: 0.875rem;
	}
</style>
