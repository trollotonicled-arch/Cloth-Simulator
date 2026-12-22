const svg = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICONS = {
  grab: svg('<path d="M8 12V6.6a1.5 1.5 0 0 1 3 0V11m0-5.4a1.5 1.5 0 0 1 3 0V11m0-4a1.5 1.5 0 0 1 3 0v6.5A6.5 6.5 0 0 1 10.5 20c-2.4 0-3.6-1-4.8-2.9L3.6 13.7a1.5 1.5 0 0 1 2.5-1.6L8 14.4"/>'),
  knife: svg('<circle cx="6" cy="6.5" r="2.7"/><circle cx="6" cy="17.5" r="2.7"/><path d="M8.3 8 20 17.5M8.3 16 20 6.5"/>'),
  line: svg('<path d="M4 20 20 4" stroke-dasharray="3 3.2"/><circle cx="4" cy="20" r="1.3"/><circle cx="20" cy="4" r="1.3"/>'),
  punch: svg('<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z"/><circle cx="12" cy="12" r="3.8" stroke-dasharray="2.6 2.2"/>'),
  pin: svg('<circle cx="12" cy="7" r="3.5"/><path d="M12 10.5V21"/>'),
  blow: svg('<path d="M3 9h10.5a2.5 2.5 0 1 0-2.4-3.2M3 13h15.5a2.5 2.5 0 1 1-2.4 3.2M3 17h7.5a2 2 0 1 1-1.9 2.6"/>'),
  ball: svg('<circle cx="15" cy="9" r="5"/><path d="M8.5 15.5 4 20M7 11.5l-3 3M12.5 17l-3 3"/>'),
  play: svg('<path d="M7.5 5v14l11-7z" fill="currentColor"/>'), pause: svg('<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="2.6"/>'),
  step: svg('<path d="M6 5.5v13l8.5-6.5z" fill="currentColor"/><path d="M18 5.5v13" stroke-width="2.2"/>'),
  reset: svg('<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4v4h4"/>'), undo: svg('<path d="M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-4"/>'),
  photo: svg('<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.5-2.5h5L16 7h2.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="13" r="3.4"/>'),
  record: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>'),
  dice: svg('<path d="M4 7h3.5c5 0 4 10 9 10H20M4 17h3.5c1.7 0 2.7-1.2 3.5-2.7M13 9.7C13.8 8.2 14.8 7 16.5 7H20M17.5 4.5 20 7l-2.5 2.5M17.5 14.5 20 17l-2.5 2.5"/>'),
  panel: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  help: svg('<path d="M9 9.2a3 3 0 1 1 4.3 2.7c-.9.5-1.3 1-1.3 2.1M12 17.3v.1"/><circle cx="12" cy="12" r="8.5"/>'), close: svg('<path d="m6 6 12 12M18 6 6 18"/>'), home: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  trash: svg('<path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7"/>'),
};
