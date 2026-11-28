import { element } from './dom';

/**
 * Light, dark, or whatever the system uses (design doc, Phase 2: "dark
 * mode"). Kept in localStorage rather than extension storage: it's a
 * per-browser preference every CeeCee page shares (they share an origin),
 * and reading it synchronously means a page never flashes the wrong theme
 * before an async read lands.
 */

export type ThemeChoice = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'ceecee-theme';
const ORDER: readonly ThemeChoice[] = ['system', 'light', 'dark'];
const LABELS: Record<ThemeChoice, string> = { system: 'System theme', light: 'Light theme', dark: 'Dark theme' };
const ICONS: Record<ThemeChoice, string> = { system: '◐', light: '☀', dark: '☾' };

function storedTheme(): ThemeChoice {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return ORDER.includes(value as ThemeChoice) ? (value as ThemeChoice) : 'system';
  } catch {
    return 'system';
  }
}

function setTheme(choice: ThemeChoice): void {
  if (choice === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Private windows can refuse storage; the theme still applies to this page.
  }
}

/** Call before the page renders. Also follows a change made on another CeeCee page. */
export function applyStoredTheme(): void {
  setTheme(storedTheme());
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) setTheme(storedTheme());
  });
}

/** A round button that cycles system → light → dark. */
export function themeToggle(): HTMLButtonElement {
  const button = element('button', 'icon-button theme-toggle');
  button.type = 'button';
  const show = () => {
    const current = storedTheme();
    const next = ORDER[(ORDER.indexOf(current) + 1) % ORDER.length]!;
    button.textContent = ICONS[current];
    button.title = `${LABELS[current]}. Click for ${LABELS[next].toLowerCase()}.`;
    button.setAttribute('aria-label', `${LABELS[current]}; switch to ${LABELS[next].toLowerCase()}`);
  };
  button.addEventListener('click', () => {
    const current = storedTheme();
    setTheme(ORDER[(ORDER.indexOf(current) + 1) % ORDER.length]!);
    show();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) show();
  });
  show();
  return button;
}
