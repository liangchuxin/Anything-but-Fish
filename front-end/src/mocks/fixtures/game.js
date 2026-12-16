export const chapters = [
  {
    id: "ancient-gold-coin", title: "An Ancient Gold Coin",
    entryIds: Array.from({ length: 48 }, (_, index) => 1001 + index),
    unlocks: { 1002: "ivan", 1003: "ona" },
    factEntries: [1004, 1015, 1027, 1043], completionFacts: 2,
    completionReward: "ancient-coin",
    photo: {
      id: "photo-1", title: "Ancient gold coin",
      description: "Desire drives two researchers to fight over a rare mineral. The mineral is cursed: the more people possess, the more they crave. Their conflict ends in a fatal stabbing.",
    },
  },
  {
    id: "the-white-bench", title: "The White Bench", prerequisiteId: "ancient-gold-coin",
    // Added pages keep their own IDs, so the reading order is not numeric.
    entryIds: [
      2001, 2041, 2002, 2003, 2042, 2004, 2043, 2005, 2006, 2007,
      2044, 2008, 2045, 2009, 2046, 2010, 2011, 2047, 2012, 2013,
      2014, 2048, 2015, 2049, 2016, 2050, 2017, 2018, 2051, 2019,
      2052, 2020, 2021, 2053, 2022, 2054, 2023, 2024, 2055, 2025,
      2056, 2026, 2057, 2027, 2058, 2028, 2029, 2059, 2030, 2031,
      2060, 2032, 2061, 2033, 2034, 2062, 2035, 2063, 2036, 2064,
      2037, 2038, 2065, 2039, 2040, 2066,
    ],
    entryRewards: { 2066: "butterfly-specimen" },
    photo: {
      id: "photo-2", title: "White bench",
      description: "A new friendship hides a terrible secret. A human-like monster disguises herself to gain a researcher's trust, only to kill him in the end.",
    },
  },
];

export const characters = {
  cislo: { displayName: "Cislobog Raskolnikova", description: "A curious, persistent woman investigating the disappearance of a mysterious fishing organization." },
  ivan: { displayName: "Ivan Likhov", description: "A young investigator who graduated from university recently and has just joined the organization." },
  ona: { displayName: "Ona Laimaitė", description: "A tall senior investigator, approximately thirty years old." },
};

export const items = [
  { id: "ancient-coin", name: "Ancient gold coin", type: "Relic", count: 1, icon: "coin", description: "A worn coin recovered from the investigators' belongings. Its markings match a warning in their field notes." },
  { id: "butterfly-specimen", name: "Jacob’s Butterfly Specimen", type: "Relic", count: 1, icon: "butterfly-specimen", description: "A pinned butterfly in a cracked specimen case. Found beneath the white bench after Jacob disappeared." },
];

export const defaults = {
  settings: { soundVolume: 70, ambientVolume: 50, language: "en" },
  labels: {
    en: { title: "Settings", sound: "Sound effects", ambient: "Ambient sound", language: "Language", apply: "Apply settings", saving: "Applying…", saved: "Settings applied.", timeout: "This is taking too long. Please try again." },
    zh: { title: "设置", sound: "音效音量", ambient: "环境音音量", language: "语言", apply: "应用设置", saving: "正在应用…", saved: "设置已应用。", timeout: "请求超时，请重试。" },
  },
  languages: [{ value: "en", label: "English" }, { value: "zh", label: "Chinese" }],
};

// One independent profile per worker startup. Refresh discards all writes.
export function createProfile(empty) {
  return {
    settings: { ...defaults.settings },
    onboarding: { storyGuideSeen: false, mainMenuGuideSeen: false, collectionsGuideSeen: false },
    slots: ["slot-1", "slot-2", "slot-3"].map((id) => ({ id, save: null })),
    inventory: { capacity: 20, items: [] },
    unlocked: new Map(empty ? [] : [["cislo", "2026-11-04T00:00:00.000Z"]]),
    progress: Object.fromEntries(chapters.map(({ id }) => [
      id, { chapterId: id, entryId: null, furthestEntryId: null, completedAt: null },
    ])),
    resume: { chapterId: chapters[0].id, entryId: chapters[0].entryIds[0] },
  };
}
