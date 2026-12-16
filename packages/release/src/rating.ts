// Apple's age rating questionnaire (version apple-2026-09) and the IARC worksheet (iarc-2026-12), as data
// (docs/release-requirements.md §10.5, §10.6). The rating is computed here, never by a model.

export const LEVELS = ['NONE', 'INFREQUENT_OR_MILD', 'FREQUENT_OR_INTENSE'] as const;
export type Level = (typeof LEVELS)[number];
export interface RatingQuestion { id: string; group: string; question: string; kind: 'bool' | 'level' }

const q = (group: string, kind: 'bool' | 'level', list: [string, string][]): RatingQuestion[] => list.map(([id, question]) => ({ id, group, question, kind }));
export const APPLE_QUESTIONS: RatingQuestion[] = [
  ...q('In-App Controls', 'bool', [['parentalControls', 'Parental Controls'], ['ageAssurance', 'Age Assurance']]),
  ...q('Capabilities', 'bool', [['unrestrictedWebAccess', 'Unrestricted Web Access'], ['userGeneratedContent', 'User-Generated Content'], ['socialMedia', 'Social Media'], ['socialMediaAgeRestricted', 'Social Media Disabled for Users Under 13'], ['messagingAndChat', 'Messaging and Chat'], ['sharedLocation', 'Shared Location'], ['advertising', 'Advertising']]),
  ...q('Mature Themes', 'level', [['profanityOrCrudeHumor', 'Profanity or Crude Humor'], ['horrorOrFearThemes', 'Horror/Fear Themes'], ['alcoholTobaccoOrDrugUseOrReferences', 'Alcohol, Tobacco, or Drug Use or References']]),
  ...q('Mature Themes', 'bool', [['datingAndRelationships', 'Dating and Relationships']]),
  ...q('Medical or Wellness', 'level', [['medicalOrTreatmentInformation', 'Medical or Treatment Information']]),
  ...q('Medical or Wellness', 'bool', [['healthOrWellnessTopics', 'Health or Wellness Topics']]),
  ...q('Sexuality or Nudity', 'level', [['matureOrSuggestiveThemes', 'Mature or Suggestive Themes'], ['sexualContentOrNudity', 'Sexual Content or Nudity'], ['sexualContentGraphicAndNudity', 'Graphic Sexual Content and Nudity']]),
  ...q('Violence', 'level', [['violenceCartoonOrFantasy', 'Cartoon or Fantasy Violence'], ['violenceRealistic', 'Realistic Violence'], ['violenceRealisticProlongedGraphicOrSadistic', 'Prolonged Graphic or Sadistic Realistic Violence'], ['gunsOrOtherWeapons', 'Guns or Other Weapons']]),
  ...q('Chance-Based Activities', 'bool', [['gambling', 'Gambling']]),
  ...q('Chance-Based Activities', 'level', [['gamblingSimulated', 'Simulated Gambling'], ['contests', 'Contests']]),
  ...q('Chance-Based Activities', 'bool', [['lootBox', 'Loot Boxes']]),
];
export const APPLE_VERSION = 'apple-2026-09';
export const IARC_VERSION = 'iarc-2026-12';

/** "<id>" takes <options>, or null when the value fits. */
export function ratingValueProblem(id: string, v: unknown): string | null {
  const qq = APPLE_QUESTIONS.find((x) => x.id === id);
  if (!qq) return `"${id}" is not one of Apple's age rating questions`;
  if (qq.kind === 'bool') return typeof v === 'boolean' ? null : `"${id}" takes true or false`;
  return LEVELS.includes(v as Level) ? null : `"${id}" takes ${LEVELS.join(', ')}`;
}

export type Rating = '4+' | '9+' | '13+' | '16+' | '18+' | 'Unrated';
const ORDER: Rating[] = ['4+', '9+', '13+', '16+', '18+', 'Unrated'];

/** The rating the answers give (S20): the highest any answer triggers. */
export function appleRating(a: Record<string, unknown>): Rating {
  const lvl = (k: string) => (a[k] === 'FREQUENT_OR_INTENSE' ? 2 : a[k] === 'INFREQUENT_OR_MILD' ? 1 : 0);
  const yes = (k: string) => a[k] === true;
  const hits: Rating[] = ['4+'];
  const at = (r: Rating, cond: boolean) => cond && hits.push(r);
  at('9+', ['profanityOrCrudeHumor', 'horrorOrFearThemes', 'matureOrSuggestiveThemes', 'violenceCartoonOrFantasy', 'gunsOrOtherWeapons'].some((k) => lvl(k) === 1) || yes('healthOrWellnessTopics') || yes('lootBox'));
  at('13+', yes('socialMedia') || ['profanityOrCrudeHumor', 'horrorOrFearThemes', 'violenceCartoonOrFantasy', 'gunsOrOtherWeapons', 'contests'].some((k) => lvl(k) === 2) || ['alcoholTobaccoOrDrugUseOrReferences', 'medicalOrTreatmentInformation', 'sexualContentOrNudity', 'violenceRealistic', 'gamblingSimulated'].some((k) => lvl(k) === 1));
  at('16+', yes('unrestrictedWebAccess') || lvl('medicalOrTreatmentInformation') === 2 || lvl('matureOrSuggestiveThemes') === 2);
  at('18+', lvl('alcoholTobaccoOrDrugUseOrReferences') === 2 || yes('datingAndRelationships') || lvl('sexualContentOrNudity') === 2 || lvl('violenceRealistic') === 2 || yes('gambling') || lvl('gamblingSimulated') === 2);
  at('Unrated', lvl('sexualContentGraphicAndNudity') > 0 || lvl('violenceRealisticProlongedGraphicOrSadistic') > 0);
  return hits.reduce((m, r) => (ORDER.indexOf(r) > ORDER.indexOf(m) ? r : m), '4+' as Rating);
}

/** The questions that are asked now: the under-13 one only follows Social Media. */
export const appleQuestionsFor = (a: Record<string, unknown>) => APPLE_QUESTIONS.filter((x) => x.id !== 'socialMediaAgeRestricted' || a.socialMedia === true);

// ── Google Play's questionnaire (IARC): notes, not a rating ─────────────────────

export interface IarcTopic { id: string; topic: string; maybe?: boolean; from?: (a: Record<string, unknown>) => 'yes' | 'no' | undefined }
const fromApple = (k: string) => (a: Record<string, unknown>) => (a[k] === undefined ? undefined : a[k] === true || (typeof a[k] === 'string' && a[k] !== 'NONE') ? 'yes' : 'no');
export const IARC_TOPICS: IarcTopic[] = [
  { id: 'focus', topic: 'Focus of the App' },
  { id: 'presentation', topic: 'Presentation' },
  { id: 'violence', topic: 'Violent Material' },
  { id: 'pixelated', topic: 'Pixelated or Childlike Style' },
  { id: 'reactions', topic: 'Reactions' },
  { id: 'sexual', topic: 'Sexual Material', from: fromApple('sexualContentOrNudity') },
  { id: 'sexualActivity', topic: 'Depictions of Sexual Activity' },
  { id: 'outfits', topic: 'Provocative Outfits' },
  { id: 'under18', topic: 'Under 18 Sexual Situations' },
  { id: 'alcohol', topic: 'Alcohol', from: fromApple('alcoholTobaccoOrDrugUseOrReferences') },
  { id: 'drugs', topic: 'Illegal or Recreational Drugs' },
  { id: 'drugIncentives', topic: 'Incentives for Illegal Drugs' },
  { id: 'casinos', topic: 'Casinos, Gambling Halls, or Racetracks', from: fromApple('gambling') },
  { id: 'crime', topic: 'Criminal Instruction' },
  { id: 'nazi', topic: 'Nazi Symbols or References' },
  { id: 'ugc', topic: 'Social Networking, Forums, and UGC Sharing', from: fromApple('userGeneratedContent') },
  { id: 'interaction', topic: 'Online Interaction or Content Exchange', from: fromApple('messagingAndChat') },
  { id: 'location', topic: "Displays User's Location to Others", from: fromApple('sharedLocation') },
  { id: 'purchases', topic: 'Digital Purchases' },
  { id: 'language', topic: 'Language or profanity', maybe: true, from: fromApple('profanityOrCrudeHumor') },
  { id: 'humour', topic: 'Crude humour', maybe: true },
  { id: 'fear', topic: 'Fear or horror', maybe: true, from: fromApple('horrorOrFearThemes') },
  { id: 'tobacco', topic: 'Tobacco', maybe: true },
  { id: 'simGambling', topic: 'Simulated gambling', maybe: true, from: fromApple('gamblingSimulated') },
  { id: 'discrimination', topic: 'Discrimination', maybe: true },
  { id: 'internet', topic: 'Unrestricted internet', maybe: true, from: fromApple('unrestrictedWebAccess') },
  { id: 'lootBoxes', topic: 'Random paid items (loot boxes)', maybe: true, from: fromApple('lootBox') },
];
