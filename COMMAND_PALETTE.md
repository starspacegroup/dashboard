# Command Palette Feature

## Overview

The command palette is an app-wide feature that provides quick access to various
commands and search functionality.

## Usage

### Opening the Command Palette

- Press the **ESC** key anywhere in the app to toggle the command palette
  (with a settings panel or a picker open, ESC closes that and nothing else)
- Click the **⌘** button in the header navigation

### Available Commands

#### Search Commands

These commands allow you to quickly search external services:

1. **Google Search** - `g <search term>`
   - Example: Type `g hello world` and press Enter
   - Opens Google search in a new tab

2. **Amazon Search** - `am <search term>`
   - Example: Type `am laptop` and press Enter
   - Opens Amazon search in a new tab

#### Widget navigation

Every widget on the dashboard has a command, **Go to widget: <title>**. Type part of the title or its kind
(`weather`, `pull requests`, `crypto`) and press Enter: the page scrolls to the widget, focuses it and rings it
for a moment. A collapsed widget is expanded first. From another page it takes you back to the dashboard first. Commands are added, renamed and
removed as widgets are added, renamed and removed (`src/lib/stores/widgetCommands.ts`, started from
`+layout.svelte`). Live titles (price, temperature) are not used, only the saved title.

#### Theme Commands

Switch between different theme modes:

1. **Theme: Light** - Switch to light theme
2. **Theme: Dark** - Switch to dark theme
3. **Theme: Auto** - Follow system theme preference

### Navigation

- **↑/↓ Arrow Keys** - Navigate through commands
- **Enter** - Execute the selected command
- **ESC** - Close the command palette
- **Type to search** - Filter commands by name or description

## Implementation

### Files Created

1. `src/lib/stores/commands.ts` - Store for managing available commands
2. `src/lib/components/CommandPalette.svelte` - Main command palette component

### Files Modified

1. `src/routes/+layout.svelte` - Added command palette integration and ESC key
   handler

## Extending the Command Palette

To add new commands, modify `src/lib/stores/commands.ts`:

```typescript
{
  id: 'unique-command-id',
  name: 'Command Name',
  description: 'Command description (shortcut %s)',
  shortcut: 'shortcut', // Optional: for quick access
  category: 'search' | 'theme' | 'navigation' | 'custom',
  execute: (query?: string) => {
    // Command implementation
  }
}
```

### Example: Adding a Wikipedia Search Command

```typescript
{
  id: 'wikipedia-search',
  name: 'Wikipedia Search',
  description: 'Search Wikipedia (wiki %s)',
  shortcut: 'wiki',
  category: 'search',
  execute: (query?: string) => {
    if (browser && query) {
      const searchQuery = encodeURIComponent(query);
      window.open(`https://en.wikipedia.org/wiki/Special:Search?search=${searchQuery}`, '_blank');
    }
  }
}
```

## Place lookup (weather preview)

Type a city or place (3+ characters, not a search shortcut like `g …`) and, after 300 ms, the palette
geocodes it (`/api/geocode`) and lists up to three **Weather: <place>** rows after the matching commands.
A card above the list previews the highlighted place's current weather (`/api/weather`, in the saved
°F/°C choice); with no place highlighted it previews the first place, and a place that already has a weather
widget sorts first.

- **Enter** on a place row: go to the existing weather widget for it, or add a new one (first section,
  location already set, so there is no setup step) and reveal it.
- **Shift+Enter** (or "Add another"): add a widget even when one exists.
- Logic that doesn't need the DOM lives in `src/lib/utils/placeSearch.ts` (tested): same-place matching
  (within 0.05°), building the widget, and what counts as a place query.

### Previews are fast and recoverable

The place card reads `/api/weather/preview` (current conditions plus today's high/low from one small Open-Meteo
call, 10-minute in-memory cache, one server retry), not the full `/api/weather` forecast. A failed preview is
retried once by the client and never remembered, so selecting the place again (or "Retry") asks again.

## Live view of a widget

Highlight any **Go to widget** row and a card above the list mirrors that widget: the palette clones its DOM
(inert, ids stripped, iframes removed, collapsed widgets shown open) and re-clones every second while it is on
screen, skipping the swap when nothing changed. It is a snapshot of what the widget shows, not a second
instance, so it costs no extra requests.

### Weather previews are the full widget

A searched place, or a highlighted weather widget, shows the whole weather widget (header, globe with sun and moon, forecast icons and graph) at 80% scale, with the globe on the left and the forecast on the right. There is no separate text card.

- Every weather preview is a fresh, inert `WeatherWidget` with the `sideBySide` prop, which sizes the globe to half the width. It is not a copy of the page's widget: a copy keeps the dashboard's stacked sizing, which squeezed the forecast. A place or highlighted widget already on the dashboard uses that widget's own settings (location, unit) under the id `preview-<widget id>`. A new place is keyed `preview-new-<lat>,<lon>`. Nothing is saved. The forecast takes a moment to load (the server caches it for 10 minutes), and cached forecasts under preview ids are removed when the palette closes.
- Only other widget types still use the page-mirror live view.
- A place gets "Go to widget" / "Add another" / "Add weather widget" buttons under the preview.
- `/api/weather/preview` is no longer used by the palette.

The weather preview follows the **highlighted row** only: a place row shows that place, a weather widget row shows that widget, and any other row shows no weather. The first place found is not previewed while another row is highlighted. If the server can't name a place ("Unknown Location"), the widget shows the name of the location it was given.
