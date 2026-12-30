import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { clearLiveTitle, liveTitles, setLiveTitle } from './liveTitles';
import { clearWidgetAlert, setWidgetAlerts, widgetAlerts, type WidgetAlert } from './widgetAlerts';

// A widget that publishes when these stores change would loop forever, and freeze
// the page, if publishing the same thing still told subscribers something happened.

type Store = { subscribe: (run: () => void) => () => void };

/** How many times `store` notifies while `act` runs. */
function notifications(store: Store, act: () => void): number {
	let count = 0;
	const stop = store.subscribe(() => count++);
	count = 0; // the call made on subscribing is not a change
	act();
	stop();
	return count;
}

const widgetId = fc.uuid();

const title = fc.oneof(
	fc.string(),
	fc.array(fc.record({ text: fc.string(), color: fc.option(fc.string(), { nil: undefined }) }))
);

const alert: fc.Arbitrary<WidgetAlert> = fc.record({
	event: fc.string(),
	severity: fc.string(),
	headline: fc.string(),
	endsText: fc.string(),
	description: fc.string(),
	instruction: fc.string(),
	areaDesc: fc.string(),
	senderName: fc.string(),
	onsetText: fc.string(),
	endsFullText: fc.string(),
	urgency: fc.string(),
	certainty: fc.string()
});

describe('widget frame stores', () => {
	it('stay quiet for an unchanged title or a repeated clear', async () => {
		await fc.assert(
			fc.property(widgetId, title, (id, value) => {
				setLiveTitle(id, value);
				const same = notifications(liveTitles, () => setLiveTitle(id, structuredClone(value)));
				const cleared = notifications(liveTitles, () => clearLiveTitle(id));
				const again = notifications(liveTitles, () => clearLiveTitle(id));
				return same === 0 && cleared === 1 && again === 0;
			})
		);
	});

	it('stay quiet for unchanged alerts or a repeated clear', async () => {
		await fc.assert(
			fc.property(widgetId, fc.array(alert, { minLength: 1 }), (id, alerts) => {
				setWidgetAlerts(id, alerts);
				const same = notifications(widgetAlerts, () => setWidgetAlerts(id, structuredClone(alerts)));
				const cleared = notifications(widgetAlerts, () => clearWidgetAlert(id));
				const again = notifications(widgetAlerts, () => clearWidgetAlert(id));
				return same === 0 && cleared === 1 && again === 0;
			})
		);
	});
});
