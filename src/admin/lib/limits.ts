import type { SiteSettings } from '../../shared/api.ts';

type NumberKey = {
  [K in keyof SiteSettings['limits']]: SiteSettings['limits'][K] extends number ? K : never;
}[keyof SiteSettings['limits']];

export interface LimitField {
  key: NumberKey;
  min: number;
  max: number;
  text:
    | 'perSession'
    | 'perIpMinute'
    | 'perIpDay'
    | 'perSiteDay'
    | 'tokenBudget'
    | 'prepBudget'
    | 'maxQuestion'
    | 'maxAnswer';
}

/** The same ranges as server/site-settings.ts, which would otherwise adjust a value without saying so. */
export const LIMIT_FIELDS: LimitField[] = [
  { key: 'dailyTokenBudget', text: 'tokenBudget', min: 0, max: 10_000_000_000 },
  { key: 'dailyPrepTokens', text: 'prepBudget', min: 0, max: 10_000_000_000 },
  { key: 'perSiteDailyQuestions', text: 'perSiteDay', min: 0, max: 10_000_000 },
  { key: 'perIpPerDay', text: 'perIpDay', min: 1, max: 100_000 },
  { key: 'perIpPerMinute', text: 'perIpMinute', min: 1, max: 1000 },
  { key: 'perSessionPerMinute', text: 'perSession', min: 1, max: 120 },
  { key: 'maxQuestionChars', text: 'maxQuestion', min: 20, max: 4000 },
  { key: 'maxAnswerTokens', text: 'maxAnswer', min: 100, max: 8000 },
];

export const inRange = (value: number, min: number, max: number): boolean =>
  Number.isInteger(value) && value >= min && value <= max;
