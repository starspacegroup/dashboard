# Command Palette Feature

## Overview

The command palette is an app-wide feature that provides quick access to various
commands and search functionality.

## Usage

### Opening the Command Palette

- Press the **ESC** key anywhere in the app to toggle the command palette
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

### Weather widgets in the live view

A highlighted weather widget shows a mini copy of the real widget (orb, moon, forecast icons, graph, header), scaled to 60% with CSS `zoom`, beside a text card with the current reading ("Weather now"). The mirror refreshes every second like any live view. The card loads the reading from the widget's own location through the light preview endpoint. It has no add buttons, and readings are cleared each time the palette opens.

### Place previews are the full widget too

Typing a place shows the same mini widget beside the reading. A place that is already on the dashboard mirrors that widget. A new place gets a real, inert weather widget built from its location (id `preview-<lat>,<lon>`, nothing saved). Its full forecast takes a moment to load, so the text card loads first. The preview widgets' cached forecasts are removed when the palette closes.
