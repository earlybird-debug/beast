/*
 * Local, rule-based suggestions. No network or AI service is used.
 * Suggestions are only offers: captures stay in the Inbox and nothing is applied without a click.
 */

const TOPIC_RULES = [
  {
    tag: 'design',
    words: ['design', 'layout', 'grid', 'typography', 'typeface', 'font', 'poster', 'brand', 'branding', 'editorial', 'interface', 'website'],
  },
  {
    tag: 'inspiration',
    words: ['inspiration', 'inspo', 'reference', 'moodboard', 'mood board', 'pinterest'],
  },
  {
    tag: 'architecture',
    words: ['architecture', 'architect', 'building', 'facade', 'concrete', 'stair', 'staircase', 'structure'],
  },
  {
    tag: 'interiors',
    words: ['interior', 'room', 'chair', 'lamp', 'shelf', 'shelves', 'furniture', 'home', 'kitchen', 'corner'],
  },
  {
    tag: 'ceramics',
    words: ['ceramic', 'ceramics', 'pottery', 'clay', 'kiln', 'glaze', 'vase', 'cup', 'plate', 'bowl'],
  },
  {
    tag: 'typography',
    words: ['typography', 'typeface', 'font', 'serif', 'sans', 'lettering', 'headline'],
  },
  {
    tag: 'reading',
    words: ['read', 'reading', 'book', 'essay', 'article', 'library', 'research', 'study', 'notebook', 'notes'],
  },
  {
    tag: 'writing',
    words: ['write', 'writing', 'essay', 'draft', 'quote', 'journal', 'sentence'],
  },
  {
    tag: 'color',
    words: ['color', 'colour', 'palette', 'blue', 'green', 'ochre', 'rust', 'coral', 'sage', 'muted', 'tone'],
  },
  {
    tag: 'materials',
    words: ['material', 'materials', 'linen', 'clay', 'oak', 'wood', 'plaster', 'concrete', 'textile', 'paper', 'glaze'],
  },
  {
    tag: 'nature',
    words: ['plant', 'garden', 'flower', 'stem', 'leaf', 'leaves', 'botanical', 'tree', 'forest'],
  },
  {
    tag: 'food',
    words: ['recipe', 'cook', 'cooking', 'bake', 'food', 'dinner', 'breakfast', 'coffee', 'tea', 'soup'],
  },
  {
    tag: 'technology',
    words: ['code', 'coding', 'software', 'app', 'tool', 'data', 'computer', 'developer'],
  },
  {
    tag: 'photography',
    words: ['photography', 'photographer', 'photo', 'portrait', 'camera', 'film', 'lens'],
  },
];

const DOMAIN_RULES = [
  { test: /(^|\.)pinterest\.com$|^pinterest\.[a-z]{2,3}(\.[a-z]{2})?$/, tag: 'inspiration' },
  { test: /(^|\.)(are\.na|tumblr\.com|dribbble\.com|behance\.net)$/, tag: 'inspiration' },
  { test: /(^|\.)(github\.com|gitlab\.com)$/, tag: 'code' },
  { test: /(^|\.)(youtube\.com|youtu\.be|vimeo\.com)$/, tag: 'video' },
  { test: /(^|\.)unsplash\.com$/, tag: 'photography' },
  { test: /(^|\.)wikipedia\.org$/, tag: 'reading' },
  { test: /(^|\.)fonts\.google\.com$/, tag: 'typography' },
];

/*
 * Collections belong to the user now, so there are no fixed collection IDs to match.
 * Each hint adds extra words when a collection's own name reads like one of these themes;
 * the collection's name and description words are always scored too.
 */
const COLLECTION_HINTS = [
  {
    test: /\b(visual|visuals|design|inspiration|reference|references|image|images|photo|photos|art|mood|moodboard|aesthetic|look)\b/i,
    words: [
      'design', 'layout', 'typography', 'typeface', 'font', 'serif', 'editorial', 'poster', 'brand',
      'architecture', 'building', 'facade', 'interior', 'room', 'chair', 'lamp', 'furniture', 'photo',
      'photography', 'ceramic', 'ceramics', 'glaze', 'color', 'colour', 'palette', 'pinterest',
      'inspiration', 'visual', 'art', 'material', 'materials', 'linen', 'clay', 'wood', 'oak', 'minimal',
    ],
    bonus: { image: 0.5 },
  },
  {
    test: /\b(read|reading|research|article|articles|book|books|study|studies|learning|library|resources?)\b/i,
    words: [
      'read', 'reading', 'article', 'essay', 'book', 'research', 'study', 'paper', 'guide', 'wiki',
      'wikipedia', 'history', 'science', 'library', 'usability', 'reference',
    ],
    bonus: {},
  },
  {
    test: /\b(idea|ideas|thought|thoughts|note|notes|writing|journal|mind|quotes?)\b/i,
    words: [
      'idea', 'ideas', 'thought', 'what if', 'maybe', 'remember', 'question', 'note', 'notes', 'write',
      'writing', 'concept', 'mind', 'think', 'thinking', 'attention', 'collecting', 'essay', 'product', 'calm',
    ],
    bonus: { thought: 1.25 },
  },
  {
    test: /\b(try|tries|recipe|recipes|make|making|project|projects|weekend|experiment|experiments|diy|craft|crafts)\b/i,
    words: [
      'try', 'recipe', 'cook', 'cooking', 'bake', 'diy', 'make', 'build', 'ceramic', 'ceramics', 'pottery',
      'glaze', 'kiln', 'handmade', 'material', 'materials', 'garden', 'organize', 'ritual', 'experiment',
      'weekend', 'cups', 'plates', 'shelf',
    ],
    bonus: {},
  },
];

const COLLECTION_STOP_WORDS = new Set([
  'and', 'the', 'for', 'with', 'from', 'that', 'this', 'into', 'things', 'stuff', 'notes', 'more', 'some',
]);

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTerm(haystack, term) {
  if (term.includes(' ')) return haystack.includes(term);
  return new RegExp(`(^|[^a-z0-9])${escapeRegex(term)}(s|es)?([^a-z0-9]|$)`).test(haystack);
}

function hostFromUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function suggestFor(fields = {}, options = {}) {
  const collections = Array.isArray(options.collections) ? options.collections : [];
  const excludeTags = new Set((options.excludeTags || []).map((tag) => String(tag).toLowerCase()));
  const currentCollectionId = options.currentCollectionId || null;
  const type = fields.type || 'link';
  const host = hostFromUrl(fields.url);
  const haystack = normalizeText(
    [fields.title, fields.note, fields.source, host].filter(Boolean).join(' ')
  );

  const suggestedTags = [];
  const addTag = (tag) => {
    if (!tag || suggestedTags.includes(tag) || excludeTags.has(tag)) return;
    if (suggestedTags.length < 3) suggestedTags.push(tag);
  };

  for (const rule of TOPIC_RULES) {
    if (rule.words.some((word) => matchesTerm(haystack, word))) addTag(rule.tag);
  }
  for (const rule of DOMAIN_RULES) {
    if (host && rule.test.test(host)) addTag(rule.tag);
  }
  if (!suggestedTags.length && type === 'thought' && normalizeText(fields.note).length > 12) {
    addTag('note');
  }

  const scores = collections
    .map((collection) => {
      const name = String(collection.name || '');
      const words = normalizeText(`${name} ${collection.description || ''}`)
        .split(' ')
        .filter((word) => word.length >= 3 && !COLLECTION_STOP_WORDS.has(word));
      const terms = new Set(words);
      let bonus = 0;
      for (const hint of COLLECTION_HINTS) {
        if (!hint.test.test(name)) continue;
        hint.words.forEach((word) => terms.add(word));
        bonus = Math.max(bonus, hint.bonus[type] || 0);
      }
      const hits = [...terms].filter((term) => matchesTerm(haystack, term)).length;
      return { id: collection.id, score: hits + bonus };
    })
    .sort((a, b) => b.score - a.score);

  let suggestedCollectionId = null;
  const top = scores[0];
  const second = scores[1] || { score: 0 };
  const existing = top && collections.find((collection) => collection.id === top.id);
  const clearWinner =
    top &&
    top.score > 0 &&
    (top.score - second.score >= 1 || (top.score >= 2 && top.score - second.score >= 0.5));
  if (existing && clearWinner && currentCollectionId !== existing.id) {
    suggestedCollectionId = existing.id;
  }

  return {
    tags: suggestedTags,
    collectionId: suggestedCollectionId,
  };
}

export function hasSuggestions(result) {
  return Boolean(result && (result.collectionId || (result.tags && result.tags.length)));
}
