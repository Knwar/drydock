// The canonical data types and purposes the inventory speaks in (docs/release-requirements.md §14), with
// what each is called in App Store Connect and in Play Console's Data safety form.

export const DATA_TYPES = {
  name: { label: 'Name', apple: ['Contact Info', 'Name', 'NAME'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_NAME'] },
  email: { label: 'Email address', apple: ['Contact Info', 'Email Address', 'EMAIL_ADDRESS'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_EMAIL'] },
  phone: { label: 'Phone number', apple: ['Contact Info', 'Phone Number', 'PHONE_NUMBER'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_PHONE'] },
  address: { label: 'Physical address', apple: ['Contact Info', 'Physical Address', 'PHYSICAL_ADDRESS'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_ADDRESS'] },
  'contact-other': { label: 'Other contact info', apple: ['Contact Info', 'Other User Contact Info', 'OTHER_CONTACT_INFO'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_OTHER_PERSONAL'] },
  'personal-other': { label: 'Other personal info', apple: ['Contact Info', 'Other User Contact Info', 'OTHER_CONTACT_INFO'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_OTHER_PERSONAL'] },
  race: { label: 'Race and ethnicity', apple: ['Sensitive Info', 'Sensitive Info', 'SENSITIVE_INFO'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_RACE_ETHNICITY'] },
  beliefs: { label: 'Political or religious beliefs', apple: ['Sensitive Info', 'Sensitive Info', 'SENSITIVE_INFO'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_POLITICAL_RELIGIOUS'] },
  orientation: { label: 'Sexual orientation or gender identity', apple: ['Sensitive Info', 'Sensitive Info', 'SENSITIVE_INFO'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_SEXUAL_ORIENTATION_GENDER_IDENTITY'] },
  sensitive: { label: 'Other sensitive info', apple: ['Sensitive Info', 'Sensitive Info', 'SENSITIVE_INFO'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_OTHER_PERSONAL'] },
  health: { label: 'Health', apple: ['Health & Fitness', 'Health', 'HEALTH'], play: ['PSL_DATA_TYPES_HEALTH_AND_FITNESS', 'PSL_HEALTH'] },
  fitness: { label: 'Fitness', apple: ['Health & Fitness', 'Fitness', 'FITNESS'], play: ['PSL_DATA_TYPES_HEALTH_AND_FITNESS', 'PSL_FITNESS'] },
  'payment-info': { label: 'Payment info', apple: ['Financial Info', 'Payment Info', 'PAYMENT_INFORMATION'], play: ['PSL_DATA_TYPES_FINANCIAL', 'PSL_CREDIT_DEBIT_BANK_ACCOUNT_NUMBER'] },
  'credit-info': { label: 'Credit info', apple: ['Financial Info', 'Credit Info', 'CREDIT_AND_FRAUD'], play: ['PSL_DATA_TYPES_FINANCIAL', 'PSL_CREDIT_SCORE'] },
  'financial-other': { label: 'Other financial info', apple: ['Financial Info', 'Other Financial Info', 'OTHER_FINANCIAL_INFO'], play: ['PSL_DATA_TYPES_FINANCIAL', 'PSL_OTHER'] },
  purchases: { label: 'Purchase history', apple: ['Purchases', 'Purchase History', 'PURCHASE_HISTORY'], play: ['PSL_DATA_TYPES_FINANCIAL', 'PSL_PURCHASE_HISTORY'] },
  'location-precise': { label: 'Precise location', apple: ['Location', 'Precise Location', 'PRECISE_LOCATION'], play: ['PSL_DATA_TYPES_LOCATION', 'PSL_PRECISE_LOCATION'] },
  'location-coarse': { label: 'Approximate location', apple: ['Location', 'Coarse Location', 'COARSE_LOCATION'], play: ['PSL_DATA_TYPES_LOCATION', 'PSL_APPROX_LOCATION'] },
  contacts: { label: 'Contacts', apple: ['Contacts', 'Contacts', 'CONTACTS'], play: ['PSL_DATA_TYPES_CONTACTS', 'PSL_CONTACTS'] },
  calendar: { label: 'Calendar events', apple: ['Other Data', 'Other Data Types', 'OTHER_DATA'], play: ['PSL_DATA_TYPES_CALENDAR', 'PSL_CALENDAR'] },
  messages: { label: 'Messages in the app', apple: ['User Content', 'Emails or Text Messages', 'EMAILS_OR_TEXT_MESSAGES'], play: ['PSL_DATA_TYPES_EMAIL_AND_TEXT', 'PSL_OTHER_MESSAGES'] },
  emails: { label: 'Emails', apple: ['User Content', 'Emails or Text Messages', 'EMAILS_OR_TEXT_MESSAGES'], play: ['PSL_DATA_TYPES_EMAIL_AND_TEXT', 'PSL_EMAILS'] },
  sms: { label: 'SMS or call log', apple: ['User Content', 'Emails or Text Messages', 'EMAILS_OR_TEXT_MESSAGES'], play: ['PSL_DATA_TYPES_EMAIL_AND_TEXT', 'PSL_SMS_CALL_LOG'] },
  'photos-videos': { label: 'Photos', apple: ['User Content', 'Photos or Videos', 'PHOTOS_OR_VIDEOS'], play: ['PSL_DATA_TYPES_PHOTOS_AND_VIDEOS', 'PSL_PHOTOS'] },
  videos: { label: 'Videos', apple: ['User Content', 'Photos or Videos', 'PHOTOS_OR_VIDEOS'], play: ['PSL_DATA_TYPES_PHOTOS_AND_VIDEOS', 'PSL_VIDEOS'] },
  audio: { label: 'Voice or sound recordings', apple: ['User Content', 'Audio Data', 'AUDIO'], play: ['PSL_DATA_TYPES_AUDIO', 'PSL_AUDIO'] },
  music: { label: 'Music files', apple: ['User Content', 'Audio Data', 'AUDIO'], play: ['PSL_DATA_TYPES_AUDIO', 'PSL_MUSIC'] },
  'audio-other': { label: 'Other audio files', apple: ['User Content', 'Audio Data', 'AUDIO'], play: ['PSL_DATA_TYPES_AUDIO', 'PSL_OTHER_AUDIO'] },
  files: { label: 'Files and docs', apple: ['User Content', 'Other User Content', 'OTHER_USER_CONTENT'], play: ['PSL_DATA_TYPES_FILES_AND_DOCS', 'PSL_FILES_AND_DOCS'] },
  gameplay: { label: 'Gameplay content', apple: ['User Content', 'Gameplay Content', 'GAMEPLAY_CONTENT'], play: ['PSL_DATA_TYPES_APP_ACTIVITY', 'PSL_USER_GENERATED_CONTENT'] },
  support: { label: 'Customer support', apple: ['User Content', 'Customer Support', 'CUSTOMER_SUPPORT'], play: ['PSL_DATA_TYPES_APP_ACTIVITY', 'PSL_USER_GENERATED_CONTENT'] },
  'content-other': { label: 'Other content people make', apple: ['User Content', 'Other User Content', 'OTHER_USER_CONTENT'], play: ['PSL_DATA_TYPES_APP_ACTIVITY', 'PSL_USER_GENERATED_CONTENT'] },
  browsing: { label: 'Web browsing history', apple: ['Browsing History', 'Browsing History', 'BROWSING_HISTORY'], play: ['PSL_DATA_TYPES_SEARCH_AND_BROWSING', 'PSL_WEB_BROWSING_HISTORY'] },
  search: { label: 'In-app search history', apple: ['Search History', 'Search History', 'SEARCH_HISTORY'], play: ['PSL_DATA_TYPES_APP_ACTIVITY', 'PSL_IN_APP_SEARCH_HISTORY'] },
  'installed-apps': { label: 'Installed apps', apple: ['Other Data', 'Other Data Types', 'OTHER_DATA'], play: ['PSL_DATA_TYPES_APP_ACTIVITY', 'PSL_APPS_ON_DEVICE'] },
  'user-id': { label: 'User ID', apple: ['Identifiers', 'User ID', 'USER_ID'], play: ['PSL_DATA_TYPES_PERSONAL', 'PSL_USER_ACCOUNT'] },
  'device-id': { label: 'Device ID', apple: ['Identifiers', 'Device ID', 'DEVICE_ID'], play: ['PSL_DATA_TYPES_IDENTIFIERS', 'PSL_DEVICE_ID'] },
  interaction: { label: 'Product interaction', apple: ['Usage Data', 'Product Interaction', 'PRODUCT_INTERACTION'], play: ['PSL_DATA_TYPES_APP_ACTIVITY', 'PSL_USER_INTERACTION'] },
  'ad-data': { label: 'Advertising data', apple: ['Usage Data', 'Advertising Data', 'ADVERTISING_DATA'], play: ['PSL_DATA_TYPES_APP_ACTIVITY', 'PSL_OTHER_APP_ACTIVITY'] },
  'usage-other': { label: 'Other usage data', apple: ['Usage Data', 'Other Usage Data', 'OTHER_USAGE_DATA'], play: ['PSL_DATA_TYPES_APP_ACTIVITY', 'PSL_OTHER_APP_ACTIVITY'] },
  crash: { label: 'Crash data', apple: ['Diagnostics', 'Crash Data', 'CRASH_DATA'], play: ['PSL_DATA_TYPES_APP_PERFORMANCE', 'PSL_CRASH_LOGS'] },
  performance: { label: 'Performance data', apple: ['Diagnostics', 'Performance Data', 'PERFORMANCE_DATA'], play: ['PSL_DATA_TYPES_APP_PERFORMANCE', 'PSL_PERFORMANCE_DIAGNOSTICS'] },
  'diagnostics-other': { label: 'Other diagnostic data', apple: ['Diagnostics', 'Other Diagnostic Data', 'OTHER_DIAGNOSTIC_DATA'], play: ['PSL_DATA_TYPES_APP_PERFORMANCE', 'PSL_OTHER_PERFORMANCE'] },
  // Apple's visionOS types have no fastlane id and no Play type
  environment: { label: 'Environment scanning', apple: ['Surroundings', 'Environment Scanning', null], play: null },
  hands: { label: 'Hands', apple: ['Body', 'Hands', null], play: null },
  head: { label: 'Head', apple: ['Body', 'Head', null], play: null },
  other: { label: 'Other data', apple: ['Other Data', 'Other Data Types', 'OTHER_DATA'], play: null },
} as const satisfies Record<string, { label: string; apple: readonly [string, string, string | null]; play: readonly [string, string] | null }>;
export type DataType = keyof typeof DATA_TYPES;
export const isDataType = (t: unknown): t is DataType => typeof t === 'string' && t in DATA_TYPES;

/** Canonical purposes: the union of Apple's six and Play's seven. */
export const PURPOSES = {
  functionality: { label: 'App functionality', apple: ['App Functionality', 'APP_FUNCTIONALITY'], play: 'PSL_APP_FUNCTIONALITY' },
  analytics: { label: 'Analytics', apple: ['Analytics', 'ANALYTICS'], play: 'PSL_ANALYTICS' },
  communications: { label: 'Developer communications', apple: ['App Functionality', 'APP_FUNCTIONALITY'], play: 'PSL_DEVELOPER_COMMUNICATIONS' },
  'own-marketing': { label: 'Your own advertising or marketing', apple: ["Developer's Advertising or Marketing", 'DEVELOPERS_ADVERTISING'], play: 'PSL_ADVERTISING' },
  'third-party-ads': { label: 'Third-party advertising', apple: ['Third-Party Advertising', 'THIRD_PARTY_ADVERTISING'], play: 'PSL_ADVERTISING' },
  security: { label: 'Fraud prevention and security', apple: ['App Functionality', 'APP_FUNCTIONALITY'], play: 'PSL_FRAUD_PREVENTION_SECURITY' },
  personalization: { label: 'Personalisation', apple: ['Product Personalization', 'PRODUCT_PERSONALIZATION'], play: 'PSL_PERSONALIZATION' },
  account: { label: 'Account management', apple: ['App Functionality', 'APP_FUNCTIONALITY'], play: 'PSL_ACCOUNT_MANAGEMENT' },
  other: { label: 'Other', apple: ['Other Purposes', 'OTHER_PURPOSES'], play: null },
} as const satisfies Record<string, { label: string; apple: readonly [string, string]; play: string | null }>;
export type Purpose = keyof typeof PURPOSES;
export const isPurpose = (p: unknown): p is Purpose => typeof p === 'string' && p in PURPOSES;

/** Apple's own order of its data categories, for the walk-through. */
export const APPLE_CATEGORY_ORDER = ['Contact Info', 'Health & Fitness', 'Financial Info', 'Location', 'Sensitive Info', 'Contacts', 'User Content', 'Browsing History', 'Search History', 'Identifiers', 'Purchases', 'Usage Data', 'Diagnostics', 'Surroundings', 'Body', 'Other Data'];
