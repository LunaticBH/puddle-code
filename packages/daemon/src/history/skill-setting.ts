import type { ProfileStore } from '../db/stores/profiles.js';

/**
 * Whether a profile has the past-chat search skill on (`historySkill`, SPEC
 * §11). The daemon's only reader of the key: the grant store and the skill
 * installer ask here. A missing profile, a stored value that does not parse
 * and a store that throws all read as off, so a failed read never grants.
 */
export function historySkillEnabled(
  profiles: Pick<ProfileStore, 'getSettings'>,
  profileId: string,
): boolean {
  try {
    return profiles.getSettings(profileId)?.historySkill === true;
  } catch {
    return false;
  }
}
