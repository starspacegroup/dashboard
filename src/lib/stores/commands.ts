import { writable } from 'svelte/store';
import { theme } from './theme';
import { browser } from '$app/environment';
import type { Place } from '$lib/utils/placeSearch';

export interface Command {
  id: string;
  name: string;
  description: string;
  shortcut?: string;
  category: 'search' | 'theme' | 'navigation' | 'custom';
  execute: (query?: string) => void;
  /** Wording that changes while the page runs (a live widget title). The palette asks when it opens and when you type, so the list never shows a stale name. */
  resolve?: () => { name?: string; description?: string };
  /** Set on rows the palette builds from a place lookup; it shows a weather preview for them. Never stored in the commands store. */
  place?: Place;
  /** Id of the weather widget already showing `place`, when there is one. */
  existingWidgetId?: string;
}

function createCommandsStore() {
  const { subscribe, set, update } = writable<Command[]>([]);

  const baseCommands: Command[] = [
    {
      id: 'google-search',
      name: 'Google Search',
      description: 'Search Google (g %s)',
      shortcut: 'g',
      category: 'search',
      execute: (query?: string) => {
        if (browser && query) {
          const searchQuery = encodeURIComponent(query);
          window.open(`https://www.google.com/search?q=${searchQuery}`, '_blank');
        }
      }
    },
    {
      id: 'amazon-search',
      name: 'Amazon Search',
      description: 'Search Amazon (am %s)',
      shortcut: 'am',
      category: 'search',
      execute: (query?: string) => {
        if (browser && query) {
          const searchQuery = encodeURIComponent(query);
          window.open(`https://www.amazon.com/s?k=${searchQuery}`, '_blank');
        }
      }
    },
    {
      id: 'theme-light',
      name: 'Theme: Light',
      description: 'Switch to light theme',
      category: 'theme',
      execute: () => {
        theme.setTheme('light');
      }
    },
    {
      id: 'theme-dark',
      name: 'Theme: Dark',
      description: 'Switch to dark theme',
      category: 'theme',
      execute: () => {
        theme.setTheme('dark');
      }
    },
    {
      id: 'theme-auto',
      name: 'Theme: Auto',
      description: 'Switch to automatic theme (follows system)',
      category: 'theme',
      execute: () => {
        theme.setTheme('auto');
      }
    }
  ];

  set(baseCommands);

  return {
    subscribe,
    addCommand: (command: Command) => {
      update(commands => {
        // Prevent duplicate commands
        if (commands.some(cmd => cmd.id === command.id)) {
          return commands;
        }
        return [...commands, command];
      });
    },
    removeCommand: (id: string) => {
      update(commands => commands.filter(cmd => cmd.id !== id));
    }
  };
}

export const commands = createCommandsStore();
