/**
 * Decision support (DSS) settings. Everything is off by default, so a
 * facility that has not switched DSS on sees no change.
 *
 * DSS_KNOWLEDGE_PUBLISH          on | off (default off). When on, activating a
 *                                rule set also publishes a knowledge release.
 *                                Releases can always be published by hand.
 * DSS_MAJOR_INTERACTION_BLOCKS   on | off (default off). When on, MAJOR drug
 *                                interactions block like CONTRAINDICATED ones
 *                                (HARD_STOP here, CRITICAL in CliniTrack).
 *                                TODO(dss-open-item-5): the build prompt marks
 *                                "MAJOR blocks" as decided but pending
 *                                confirmation. It stays off until confirmed,
 *                                so today's behaviour (MAJOR warns) does not
 *                                change for facilities.
 */
export interface DssSettings {
  knowledgePublish: boolean;
  majorInteractionBlocks: boolean;
}

const flag = (v: string | undefined) => (v ?? '').trim().toLowerCase();

export function dssSettings(env: NodeJS.ProcessEnv = process.env): DssSettings {
  return { knowledgePublish: flag(env.DSS_KNOWLEDGE_PUBLISH) === 'on', majorInteractionBlocks: flag(env.DSS_MAJOR_INTERACTION_BLOCKS) === 'on' };
}

/** Errors in the settings, for the start-up check. */
export function dssSettingErrors(env: Record<string, string | undefined>): string[] {
  const errors: string[] = [];
  for (const name of ['DSS_KNOWLEDGE_PUBLISH', 'DSS_MAJOR_INTERACTION_BLOCKS']) {
    const v = flag(env[name]);
    if (v && v !== 'on' && v !== 'off') errors.push(`${name} must be on or off.`);
  }
  return errors;
}
