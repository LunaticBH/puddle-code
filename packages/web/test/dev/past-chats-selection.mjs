/**
 * The screens a past-chats screenshot run takes. `selector` is the raw PAST_CHATS_SCREENS
 * value: undefined takes every screen, a comma-separated list takes the named screens.
 * Returns null when a name is unknown or the list names no screen at all, so a typo or an
 * empty variable fails the run instead of passing with no pictures.
 */
export function chooseScreens(screens, selector) {
  if (selector === undefined) return screens;
  const only = selector.split(',').filter(Boolean);
  if (only.length === 0) return null;
  const known = new Set(screens.map((screen) => screen.name));
  if (!only.every((name) => known.has(name))) return null;
  return screens.filter((screen) => only.includes(screen.name));
}
