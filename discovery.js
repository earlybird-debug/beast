/* Discovery: seed interpretation, source planning, relevance scoring, and saved-item matching.
 * Local text and image-feature analysis only. No user image is sent off the device.
 */

const GENERIC_WORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'your', 'you', 'are', 'was', 'were',
  'untitled', 'image', 'images', 'link', 'links', 'thought', 'thoughts', 'saved', 'about', 'have',
  'has', 'had', 'not', 'but', 'its', 'out', 'all', 'can', 'will', 'just', 'like', 'more', 'very',
  'some', 'any', 'one', 'two', 'new', 'old', 'use', 'using', 'used', 'get', 'got', 'make', 'made',
  'a', 'an', 'of', 'in', 'on', 'to', 'by', 'at', 'is', 'it', 'as', 'or', 'be', 'do', 'my', 'me',
  'art', 'arts', 'artwork', 'picture', 'pictures', 'photo', 'photos', 'photography', 'design',
  'designs', 'designer', 'creative', 'inspiration', 'inspo', 'aesthetic', 'style', 'styles',
  'idea', 'ideas', 'concept', 'concepts', 'beautiful', 'cool', 'nice', 'random', 'stuff', 'thing',
  'character', 'characters', 'fan', 'fanart', 'illustration', 'illustrations', 'drawing', 'drawings',
  'anime', 'manga', 'game', 'games', 'video', 'visual', 'reference', 'references', 'board', 'mood',
  'moodboard', 'collection', 'shelf', 'pin', 'pins', 'original', 'wallpaper', 'wallpapers',
]);

const CATEGORY_MEDIUM = {
  anime: 'anime fan art',
  game: 'game fan art',
  media: 'fan art',
};

const FRANCHISES = [
  {
    id: 'bleach', name: 'Bleach', category: 'anime', tags: ['bleach'],
    aliases: ['bleach', 'bleach anime', 'bleach manga', 'soul reaper', 'soul society', 'zanpakuto', 'bankai', 'hollow ichigo'],
    exclude: ['cleaning', 'laundry', 'detergent', 'stain', 'mold', 'disinfect', 'cleaning product', 'bleach bottle'],
    chars: [
      { name: 'Ichigo Kurosaki', aliases: ['ichigo kurosaki', 'kurosaki ichigo', 'ichigo'], tag: 'kurosaki_ichigo' },
      { name: 'Rukia Kuchiki', aliases: ['rukia kuchiki', 'kuchiki rukia', 'rukia'], tag: 'kuchiki_rukia' },
      { name: 'Byakuya Kuchiki', aliases: ['byakuya kuchiki', 'kuchiki byakuya', 'byakuya'], tag: 'kuchiki_byakuya' },
      { name: 'Sosuke Aizen', aliases: ['sosuke aizen', 'aizen sousuke', 'aizen sosuke', 'aizen'], tag: 'aizen_sousuke' },
      { name: 'Grimmjow Jaegerjaquez', aliases: ['grimmjow jaegerjaquez', 'grimmjow'], tag: 'grimmjow_jaegerjaquez' },
    ],
  },
  {
    id: 'naruto', name: 'Naruto', category: 'anime', tags: ['naruto'],
    aliases: ['naruto', 'naruto shippuden', 'uzumaki', 'sasuke', 'uchiha', 'kakashi', 'sakura haruno', 'akatsuki', 'kurama', 'boruto'],
    chars: [
      { name: 'Naruto Uzumaki', aliases: ['naruto uzumaki', 'uzumaki naruto', 'naruto'], tag: 'uzumaki_naruto', distinct: true },
      { name: 'Sasuke Uchiha', aliases: ['sasuke uchiha', 'uchiha sasuke', 'sasuke'], tag: 'uchiha_sasuke', distinct: true },
      { name: 'Kakashi Hatake', aliases: ['kakashi hatake', 'hatake kakashi', 'kakashi'], tag: 'hatake_kakashi', distinct: true },
      { name: 'Sakura Haruno', aliases: ['sakura haruno', 'haruno sakura'], tag: 'haruno_sakura' },
    ],
  },
  {
    id: 'one-piece', name: 'One Piece', category: 'anime', tags: ['one_piece'],
    aliases: ['one piece', 'straw hat', 'luffy', 'zoro', 'roronoa', 'sanji', 'nami', 'usopp', 'chopper'],
    chars: [
      { name: 'Monkey D. Luffy', aliases: ['monkey d luffy', 'monkey d. luffy', 'luffy'], tag: 'monkey_d._luffy', distinct: true },
      { name: 'Roronoa Zoro', aliases: ['roronoa zoro', 'zoro'], tag: 'roronoa_zoro', distinct: true },
    ],
  },
  {
    id: 'jujutsu-kaisen', name: 'Jujutsu Kaisen', category: 'anime', tags: ['jujutsu_kaisen'],
    aliases: ['jujutsu kaisen', 'jjk', 'gojo', 'gojou', 'satoru', 'itadori', 'yuuji', 'sukuna', 'megumi', 'nobara', 'toji'],
    chars: [
      { name: 'Satoru Gojo', aliases: ['satoru gojo', 'satoru gojou', 'gojo satoru', 'gojou satoru', 'gojo', 'gojou'], tag: 'gojou_satoru', distinct: true },
      { name: 'Yuji Itadori', aliases: ['yuji itadori', 'itadori yuji', 'itadori yuuji', 'itadori'], tag: 'itadori_yuuji', distinct: true },
    ],
  },
  {
    id: 'demon-slayer', name: 'Demon Slayer', category: 'anime', tags: ['kimetsu_no_yaiba'],
    aliases: ['demon slayer', 'kimetsu no yaiba', 'kimetsu', 'tanjiro', 'tanjirou', 'nezuko', 'zenitsu', 'inosuke', 'rengoku', 'muzan', 'giyu'],
    chars: [
      { name: 'Tanjiro Kamado', aliases: ['tanjiro kamado', 'tanjirou kamado', 'kamado tanjirou', 'tanjiro', 'tanjirou'], tag: 'kamado_tanjirou', distinct: true },
      { name: 'Nezuko Kamado', aliases: ['nezuko kamado', 'kamado nezuko', 'nezuko'], tag: 'kamado_nezuko', distinct: true },
    ],
  },
  {
    id: 'attack-on-titan', name: 'Attack on Titan', category: 'anime', tags: ['shingeki_no_kyojin'],
    aliases: ['attack on titan', 'shingeki no kyojin', 'shingeki', 'survey corps', 'eren', 'mikasa', 'levi ackerman', 'ackerman'],
    chars: [
      { name: 'Eren Yeager', aliases: ['eren yeager', 'eren', 'yeager'], tag: 'eren_yeager', distinct: true },
      { name: 'Mikasa Ackerman', aliases: ['mikasa ackerman', 'mikasa'], tag: 'mikasa_ackerman', distinct: true },
      { name: 'Levi Ackerman', aliases: ['levi ackerman', 'levi'], tag: 'levi', requiresFranchise: true },
    ],
  },
  {
    id: 'chainsaw-man', name: 'Chainsaw Man', category: 'anime', tags: ['chainsaw_man'],
    aliases: ['chainsaw man', 'csm', 'denji', 'makima', 'pochita'],
    chars: [
      { name: 'Denji', aliases: ['denji'], tag: 'denji_(chainsaw_man)', requiresFranchise: true },
      { name: 'Makima', aliases: ['makima'], tag: 'makima_(chainsaw_man)', requiresFranchise: true },
    ],
  },
  {
    id: 'my-hero-academia', name: 'My Hero Academia', category: 'anime', tags: ['boku_no_hero_academia'],
    aliases: ['my hero academia', 'boku no hero academia', 'boku no hero', 'mha', 'deku', 'midoriya', 'bakugo', 'bakugou', 'todoroki', 'all might', 'plus ultra'],
    chars: [
      { name: 'Izuku Midoriya', aliases: ['izuku midoriya', 'midoriya izuku', 'deku', 'midoriya'], tag: 'midoriya_izuku', distinct: true },
      { name: 'Katsuki Bakugo', aliases: ['katsuki bakugo', 'bakugou katsuki', 'bakugo', 'bakugou'], tag: 'bakugou_katsuki', distinct: true },
    ],
  },
  {
    id: 'dragon-ball', name: 'Dragon Ball', category: 'anime', tags: ['dragon_ball'],
    aliases: ['dragon ball', 'dragonball', 'dbz', 'goku', 'vegeta', 'frieza', 'bulma', 'super saiyan'],
    chars: [
      { name: 'Goku', aliases: ['son goku', 'goku'], tag: 'son_gokuu', distinct: true },
    ],
  },
  {
    id: 'evangelion', name: 'Neon Genesis Evangelion', category: 'anime', tags: ['neon_genesis_evangelion'],
    aliases: ['evangelion', 'neon genesis evangelion', 'eva unit', 'rei ayanami', 'ayanami rei', 'asuka langley', 'asuka'],
    chars: [
      { name: 'Rei Ayanami', aliases: ['rei ayanami', 'ayanami rei', 'rei'], tag: 'ayanami_rei', requiresFranchise: true },
    ],
  },
  {
    id: 'hunter-x-hunter', name: 'Hunter x Hunter', category: 'anime', tags: ['hunter_x_hunter'],
    aliases: ['hunter x hunter', 'hxh', 'gon freecss', 'killua', 'kurapika', 'hisoka'],
    chars: [
      { name: 'Gon Freecss', aliases: ['gon freecss', 'gon'], tag: 'gon_freecss', requiresFranchise: true },
      { name: 'Killua Zoldyck', aliases: ['killua zoldyck', 'killua'], tag: 'killua_zoldyck', distinct: true },
    ],
  },
  {
    id: 'sword-art-online', name: 'Sword Art Online', category: 'anime', tags: ['sword_art_online'],
    aliases: ['sword art online', 'sao', 'kirito', 'asuna'],
    chars: [
      { name: 'Kirito', aliases: ['kirito', 'kirigaya kazuto'], tag: 'kirigaya_kazuto', distinct: true },
      { name: 'Asuna', aliases: ['asuna yuuki', 'yuuki asuna', 'asuna'], tag: 'yuuki_asuna', distinct: true },
    ],
  },
  {
    id: 'studio-ghibli', name: 'Studio Ghibli', category: 'anime', tags: ['studio_ghibli'],
    aliases: ['studio ghibli', 'ghibli', 'totoro', 'spirited away', 'chihiro', 'howl moving castle', 'princess mononoke'],
    chars: [],
  },
  {
    id: 'genshin-impact', name: 'Genshin Impact', category: 'game', tags: ['genshin_impact'],
    aliases: ['genshin impact', 'genshin', 'teyvat', 'paimon', 'raiden shogun', 'zhongli', 'hu tao', 'hutao', 'furina', 'nahida', 'scaramouche'],
    chars: [
      { name: 'Raiden Shogun', aliases: ['raiden shogun', 'raiden'], tag: 'raiden_shogun', requiresFranchise: true },
      { name: 'Hu Tao', aliases: ['hu tao', 'hutao'], tag: 'hu_tao_(genshin_impact)' },
    ],
  },
  {
    id: 'honkai-star-rail', name: 'Honkai: Star Rail', category: 'game', tags: ['honkai:_star_rail'],
    aliases: ['honkai star rail', 'honkai: star rail', 'star rail', 'hsr', 'kafka', 'dan heng', 'march 7th', 'firefly', 'acheron'],
    chars: [
      { name: 'Kafka', aliases: ['kafka'], tag: 'kafka_(honkai:_star_rail)', requiresFranchise: true },
    ],
  },
  {
    id: 'honkai-impact', name: 'Honkai Impact 3rd', category: 'game', tags: ['honkai_impact'],
    aliases: ['honkai impact', 'honkai impact 3rd', 'kiana kaslana', 'raiden mei'],
    chars: [],
  },
  {
    id: 'fate', name: 'Fate', category: 'anime', tags: ['fate/grand_order', 'fate/stay_night'],
    aliases: ['fate stay night', 'fate/stay night', 'fate grand order', 'fate/grand order', 'fgo', 'tohsaka rin', 'rin tohsaka', 'shirou emiya'],
    chars: [
      { name: 'Saber', aliases: ['saber fate', 'saber (fate)', 'artoria'], tag: 'saber_(fate)', requiresFranchise: true },
      { name: 'Rin Tohsaka', aliases: ['rin tohsaka', 'tohsaka rin', 'rin'], tag: 'tohsaka_rin', requiresFranchise: true },
    ],
  },
  {
    id: 'pokemon', name: 'Pokemon', category: 'game', tags: ['pokemon'],
    aliases: ['pokemon', 'pikachu', 'eevee', 'charizard', 'mewtwo', 'lucario', 'gardevoir', 'jigglypuff'],
    chars: [],
  },
  {
    id: 'zelda', name: 'The Legend of Zelda', category: 'game', tags: ['the_legend_of_zelda'],
    aliases: ['the legend of zelda', 'legend of zelda', 'zelda', 'breath of the wild', 'tears of the kingdom', 'hyrule', 'ganondorf', 'link zelda'],
    chars: [
      { name: 'Princess Zelda', aliases: ['princess zelda', 'zelda'], tag: 'princess_zelda', requiresFranchise: true },
    ],
  },
  {
    id: 'final-fantasy-vii', name: 'Final Fantasy VII', category: 'game', tags: ['final_fantasy_vii'],
    aliases: ['final fantasy vii', 'final fantasy 7', 'ff7', 'ffvii', 'cloud strife', 'tifa lockhart', 'sephiroth', 'aerith'],
    chars: [
      { name: 'Cloud Strife', aliases: ['cloud strife', 'cloud'], tag: 'cloud_strife', requiresFranchise: true },
      { name: 'Tifa Lockhart', aliases: ['tifa lockhart', 'tifa'], tag: 'tifa_lockhart', requiresFranchise: true },
      { name: 'Sephiroth', aliases: ['sephiroth'], tag: 'sephiroth', requiresFranchise: true },
    ],
  },
  {
    id: 'final-fantasy', name: 'Final Fantasy', category: 'game', tags: ['final_fantasy'],
    aliases: ['final fantasy'],
    chars: [],
  },
  {
    id: 'elden-ring', name: 'Elden Ring', category: 'game', tags: ['elden_ring'],
    aliases: ['elden ring', 'lands between', 'malenia', 'miquella', 'melina'],
    chars: [],
  },
  {
    id: 'dark-souls', name: 'Dark Souls', category: 'game', tags: ['dark_souls'],
    aliases: ['dark souls', 'ashen one', 'artorias', 'gwyn'],
    chars: [],
  },
  {
    id: 'bloodborne', name: 'Bloodborne', category: 'game', tags: ['bloodborne'],
    aliases: ['bloodborne', 'hunter dream', 'lady maria', 'orphan of kos'],
    chars: [],
  },
  {
    id: 'nier-automata', name: 'NieR: Automata', category: 'game', tags: ['nier:automata'],
    aliases: ['nier automata', 'nier:automata', 'yorha', '2b', '9s'],
    chars: [
      { name: '2B', aliases: ['2b', 'yorha 2b'], tag: '2b_(nier:automata)', requiresFranchise: true },
    ],
  },
  {
    id: 'overwatch', name: 'Overwatch', category: 'game', tags: ['overwatch'],
    aliases: ['overwatch', 'tracer', 'widowmaker', 'd.va', 'genji', 'hanzo'],
    chars: [
      { name: 'Tracer', aliases: ['tracer'], tag: 'tracer_(overwatch)', requiresFranchise: true },
    ],
  },
  {
    id: 'league-of-legends', name: 'League of Legends', category: 'game', tags: ['league_of_legends'],
    aliases: ['league of legends', 'arcane', 'jinx', 'ahri', 'yasuo', 'akali'],
    chars: [
      { name: 'Jinx', aliases: ['jinx'], tag: 'jinx_(league_of_legends)', requiresFranchise: true },
    ],
  },
  {
    id: 'valorant', name: 'VALORANT', category: 'game', tags: ['valorant'],
    aliases: ['valorant', 'jett', 'reyna', 'viper valorant', 'chamber valorant'],
    chars: [
      { name: 'Jett', aliases: ['jett'], tag: 'jett_(valorant)', requiresFranchise: true },
    ],
  },
  {
    id: 'cyberpunk-edgerunners', name: 'Cyberpunk: Edgerunners', category: 'anime', tags: ['cyberpunk_edgerunners'],
    aliases: ['cyberpunk edgerunners', 'cyberpunk: edgerunners', 'edgerunners', 'lucy cyberpunk', 'david martinez', 'rebecca cyberpunk'],
    chars: [
      { name: 'Lucy', aliases: ['lucy cyberpunk', 'lucy edgerunners'], tag: 'lucy_(cyberpunk)' },
      { name: 'David Martinez', aliases: ['david martinez'], tag: 'david_martinez' },
    ],
  },
  {
    id: 'spy-x-family', name: 'Spy x Family', category: 'anime', tags: ['spy_x_family'],
    aliases: ['spy x family', 'spy family', 'anya forger', 'loid forger', 'yor forger'],
    chars: [
      { name: 'Anya Forger', aliases: ['anya forger', 'anya'], tag: 'anya_(spy_x_family)', requiresFranchise: true },
      { name: 'Loid Forger', aliases: ['loid forger', 'loid'], tag: 'loid_forger', requiresFranchise: true },
    ],
  },
  {
    id: 'frieren', name: 'Frieren', category: 'anime', tags: ['sousou_no_frieren'],
    aliases: ['frieren', 'sousou no frieren', 'beyond journey end'],
    chars: [
      { name: 'Frieren', aliases: ['frieren'], tag: 'frieren', requiresFranchise: true },
    ],
  },
  {
    id: 'tokyo-ghoul', name: 'Tokyo Ghoul', category: 'anime', tags: ['tokyo_ghoul'],
    aliases: ['tokyo ghoul', 'kaneki', 'ken kaneki', 'touka'],
    chars: [],
  },
  {
    id: 'persona-5', name: 'Persona 5', category: 'game', tags: ['persona_5'],
    aliases: ['persona 5', 'persona5', 'joker persona', 'phantom thieves'],
    chars: [],
  },
  {
    id: 'vocaloid', name: 'Vocaloid', category: 'anime', tags: ['vocaloid'],
    aliases: ['vocaloid', 'hatsune miku', 'miku hatsune', 'kagamine'],
    chars: [
      { name: 'Hatsune Miku', aliases: ['hatsune miku', 'miku hatsune', 'miku'], tag: 'hatsune_miku', requiresFranchise: true },
    ],
  },
  {
    id: 'touhou', name: 'Touhou Project', category: 'game', tags: ['touhou'],
    aliases: ['touhou', 'touhou project', 'reimu', 'marisa'],
    chars: [],
  },
  {
    id: 'hollow-knight', name: 'Hollow Knight', category: 'game', tags: ['hollow_knight'],
    aliases: ['hollow knight', 'hallownest', 'hornet hollow knight'],
    chars: [],
  },
  {
    id: 'undertale', name: 'Undertale', category: 'game', tags: ['undertale'],
    aliases: ['undertale', 'sans undertale', 'papyrus undertale', 'frisk undertale'],
    chars: [],
  },
  {
    id: 'deltarune', name: 'Deltarune', category: 'game', tags: ['deltarune'],
    aliases: ['deltarune', 'spamton', 'ralsei', 'susie deltarune'],
    chars: [],
  },
  {
    id: 'minecraft', name: 'Minecraft', category: 'game', tags: ['minecraft'],
    aliases: ['minecraft', 'creeper minecraft', 'enderman'],
    chars: [],
  },
  {
    id: 'sonic', name: 'Sonic the Hedgehog', category: 'game', tags: ['sonic_the_hedgehog'],
    aliases: ['sonic the hedgehog', 'sonic', 'tails sonic', 'knuckles', 'shadow hedgehog'],
    chars: [],
  },
  {
    id: 'super-mario', name: 'Super Mario', category: 'game', tags: ['super_mario'],
    aliases: ['super mario', 'mario', 'luigi', 'bowser', 'princess peach', 'yoshi'],
    chars: [],
  },
  {
    id: 'kirby', name: 'Kirby', category: 'game', tags: ['kirby_(series)'],
    aliases: ['kirby'],
    chars: [],
  },
  {
    id: 'metroid', name: 'Metroid', category: 'game', tags: ['metroid'],
    aliases: ['metroid', 'samus aran', 'samus'],
    chars: [],
  },
  {
    id: 'hades', name: 'Hades', category: 'game', tags: ['hades_(game)'],
    aliases: ['hades game', 'zagreus', 'melinoe'],
    chars: [],
  },
  {
    id: 'baldurs-gate-3', name: "Baldur's Gate 3", category: 'game', tags: ["baldur's_gate_3"],
    aliases: ["baldur's gate 3", 'baldurs gate 3', 'bg3', 'shadowheart', 'astarion'],
    chars: [],
  },
  {
    id: 'the-witcher', name: 'The Witcher', category: 'game', tags: ['the_witcher'],
    aliases: ['the witcher', 'witcher', 'geralt of rivia', 'geralt', 'ciri'],
    chars: [],
  },
  {
    id: 'harry-potter', name: 'Harry Potter', category: 'media', tags: ['harry_potter'],
    aliases: ['harry potter', 'hogwarts', 'hermione', 'voldemort'],
    chars: [],
  },
  {
    id: 'star-wars', name: 'Star Wars', category: 'media', tags: ['star_wars'],
    aliases: ['star wars', 'grogu', 'mandalorian', 'darth vader', 'ahsoka', 'ahsoka tano', 'jedi'],
    chars: [],
  },
  {
    id: 'marvel', name: 'Marvel', category: 'media', tags: ['marvel'],
    aliases: ['marvel', 'spider man', 'spider-man', 'spiderman', 'iron man', 'avengers', 'x men'],
    chars: [],
  },
  {
    id: 'dc-comics', name: 'DC Comics', category: 'media', tags: ['dc_comics'],
    aliases: ['dc comics', 'batman', 'superman', 'wonder woman', 'harley quinn', 'joker'],
    chars: [],
  },
];

const STYLE_RULES = [
  { label: 'ink illustration', kind: 'style', pattern: /\b(ink|inked|inktober|line ?art|monochrome|black and white|b&w|pen and ink|brush pen|manga panel)\b/ },
  { label: 'watercolor illustration', kind: 'style', pattern: /\b(watercolou?r|gouache)\b/ },
  { label: 'pencil sketch', kind: 'style', pattern: /\b(sketch|pencil|charcoal)\b/ },
  { label: 'pixel art', kind: 'style', pattern: /\bpixel art\b/ },
  { label: 'oil painting', kind: 'style', pattern: /\b(oil paint(ing)?|acrylic paint(ing)?)\b/ },
  { label: '3D render', kind: 'style', pattern: /\b(3d render|3d art|blender render)\b/ },
  { label: 'flat illustration', kind: 'style', pattern: /\bflat (illustration|design|art)\b/ },
  { label: 'vector illustration', kind: 'style', pattern: /\bvector (illustration|art|design)\b/ },
  { label: 'comic art', kind: 'style', pattern: /\b(comic art|comic book|webtoon)\b/ },
  { label: 'anime fan art', kind: 'medium', pattern: /\b(anime|manga)\b/ },
  { label: 'game fan art', kind: 'medium', pattern: /\b(game fan ?art|video game art|game art)\b/ },
  { label: 'fan art', kind: 'medium', pattern: /\bfan ?art\b/ },
  { label: 'character design', kind: 'subject', pattern: /\bcharacter design\b/ },
  { label: 'concept art', kind: 'subject', pattern: /\bconcept art\b/ },
  { label: 'graphic design', kind: 'subject', pattern: /\b(graphic design|graphic designer|graphic artwork)\b/ },
  { label: 'typography', kind: 'subject', pattern: /\b(typography|type design|lettering|typeface)\b/ },
  { label: 'poster design', kind: 'subject', pattern: /\b(poster design|poster|posters)\b/ },
  { label: 'branding', kind: 'subject', pattern: /\b(branding|brand identity|logo design|logo)\b/ },
  { label: 'editorial design', kind: 'subject', pattern: /\b(editorial design|magazine layout|layout design)\b/ },
  { label: 'packaging design', kind: 'subject', pattern: /\b(packaging design|packaging)\b/ },
  { label: 'UI design', kind: 'subject', pattern: /\b(ui design|web design|app design|interface design)\b/ },
  { label: 'minimalist design', kind: 'style', pattern: /\bminimalis(t|m)\b/ },
  { label: 'colour palette', kind: 'subject', pattern: /\b(colou?r palette|palette|colou?r study)\b/ },
  { label: 'photography', kind: 'subject', pattern: /\b(photography|photograph|portrait photo)\b/ },
  { label: 'landscape art', kind: 'subject', pattern: /\b(landscape art|environment art|environment design)\b/ },
];

const ANIME_ART_HINTS = /\b(anime|manga|fan ?art|chibi|shonen|shoujo|isekai|waifu|otaku|booru|cel shad(e|ed|ing)|sakuga|key visual)\b/;
const VISUAL_DESIGN_HINTS = /\b(graphic design|design|typography|typeface|lettering|poster|branding|logo|editorial|layout|packaging|ui|ux|web design|interface|minimalist|colou?r palette|illustration|vector|flat design|art direction|moodboard|photography|architecture|furniture|interior|fashion|print)\b/;
const GAME_HINTS = /\b(game art|video game|game illustration|pixel art|sprite art)\b/;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeText(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[_\u2013\u2014]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasPhrase(haystack, phrase) {
  if (!phrase) return false;
  return ` ${haystack} `.includes(` ${phrase} `);
}

function phraseFor(tag) {
  return normalizeText(String(tag || '').replace(/_/g, ' '));
}

export function decodeHtml(value) {
  return String(value || '')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function cleanLabel(value, max = 60) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function meaningfulTokens(text) {
  return normalizeText(text)
    .split(' ')
    .filter((word) => word.length >= 3 && !GENERIC_WORDS.has(word) && !/^\d+$/.test(word));
}

function findFranchiseByLabel(label) {
  const norm = normalizeText(label);
  if (!norm) return null;
  return (
    FRANCHISES.find(
      (entry) =>
        normalizeText(entry.name) === norm ||
        normalizeText(entry.id) === norm ||
        entry.tags.some((tag) => phraseFor(tag) === norm) ||
        entry.aliases.some((alias) => normalizeText(alias) === norm)
    ) || null
  );
}

function findCharacterByLabel(label) {
  const norm = normalizeText(label);
  if (!norm) return null;
  for (const franchise of FRANCHISES) {
    for (const character of franchise.chars || []) {
      if (
        normalizeText(character.name) === norm ||
        phraseFor(character.tag) === norm ||
        (character.aliases || []).some((alias) => normalizeText(alias) === norm)
      ) {
        return { franchise, character };
      }
    }
  }
  return null;
}

function styleRuleByLabel(label) {
  const norm = normalizeText(label);
  return STYLE_RULES.find((rule) => normalizeText(rule.label) === norm) || null;
}

export function normalizeTopics(rawTopics) {
  const list = Array.isArray(rawTopics) ? rawTopics : [];
  const seen = new Set();
  const result = [];
  for (const entry of list) {
    const raw = typeof entry === 'string' ? { label: entry } : entry && typeof entry === 'object' ? entry : null;
    if (!raw) continue;
    const label = cleanLabel(raw.label, 60);
    const norm = normalizeText(label);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    let kind = ['franchise', 'character', 'style', 'medium', 'subject', 'custom'].includes(raw.kind)
      ? raw.kind
      : 'custom';
    let tag =
      typeof raw.tag === 'string' && /^[a-z0-9_():.'-]{1,60}$/i.test(raw.tag.trim())
        ? raw.tag.trim().toLowerCase()
        : '';
    /* User-added labels (and alternatives) should reuse the known taxonomy instead of staying opaque custom text. */
    const franchiseHit = findFranchiseByLabel(label);
    const characterHit = franchiseHit ? null : findCharacterByLabel(label);
    if (kind === 'custom') {
      if (franchiseHit) {
        kind = 'franchise';
        if (!tag) tag = franchiseHit.tags[0] || '';
      } else if (characterHit) {
        kind = 'character';
        if (!tag) tag = characterHit.character.tag || '';
      } else {
        const styleRule = styleRuleByLabel(label);
        if (styleRule) kind = styleRule.kind || 'style';
      }
    } else if ((kind === 'franchise' || kind === 'character') && !tag) {
      if (franchiseHit) tag = franchiseHit.tags[0] || '';
      else if (characterHit) tag = characterHit.character.tag || '';
    }
    const confidence = ['high', 'medium', 'low'].includes(raw.confidence) ? raw.confidence : 'medium';
    result.push({ label, kind, tag, confidence, inferred: raw.inferred === true });
    if (result.length >= 10) break;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Source plan and terminology                                         */
/* ------------------------------------------------------------------ */

export function buildPlan({ topics: rawTopics = [], image = null, ocrText = '', env = {} } = {}) {
  const topics = normalizeTopics(rawTopics);
  const franchiseEntries = [];
  const characterEntries = [];
  const styleEntries = [];
  const customEntries = [];

  for (const topic of topics) {
    const norm = normalizeText(topic.label);
    if (!norm) continue;
    if (topic.kind === 'franchise') {
      const franchise = findFranchiseByLabel(topic.label);
      if (franchise && !franchiseEntries.some((entry) => entry.franchise.id === franchise.id)) {
        franchiseEntries.push({ franchise, topic });
      } else if (!franchise) {
        customEntries.push(topic);
      }
    } else if (topic.kind === 'character') {
      const found = findCharacterByLabel(topic.label);
      if (found && !characterEntries.some((entry) => entry.character.tag === found.character.tag)) {
        characterEntries.push({ ...found, topic });
      } else if (!found) {
        customEntries.push(topic);
      }
    } else if (styleRuleByLabel(topic.label) || topic.kind === 'style' || topic.kind === 'medium' || topic.kind === 'subject') {
      if (styleRuleByLabel(topic.label)) styleEntries.push({ rule: styleRuleByLabel(topic.label), topic });
      else customEntries.push(topic);
    } else {
      customEntries.push(topic);
    }
  }

  /* If a character was supplied without its series chip, include its series. */
  for (const { franchise } of characterEntries) {
    if (!franchiseEntries.some((entry) => entry.franchise.id === franchise.id)) {
      franchiseEntries.push({
        franchise,
        topic: { label: franchise.name, kind: 'franchise', tag: franchise.tags[0] || '', confidence: 'medium' },
      });
    }
  }

  const seedText = normalizeText(
    [topics.map((topic) => topic.label).join(' '), ocrText].join(' ')
  );
  const imageHints = image && typeof image === 'object' ? image : null;
  const textHasAnime = ANIME_ART_HINTS.test(seedText) || franchiseEntries.some((entry) => entry.franchise.category === 'anime');
  const textHasGame = GAME_HINTS.test(seedText) || franchiseEntries.some((entry) => entry.franchise.category === 'game');
  const textHasDesign = VISUAL_DESIGN_HINTS.test(seedText);
  const hasArtWorkEvidence = Boolean(
    imageHints ||
      styleEntries.length ||
      topics.some((topic) => topic.kind !== 'franchise' && topic.kind !== 'character')
  );

  let domain = 'unknown';
  if (
    franchiseEntries.length ||
    characterEntries.length ||
    ANIME_ART_HINTS.test(seedText) ||
    GAME_HINTS.test(seedText)
  ) {
    domain = 'anime-art';
  } else if (textHasDesign && hasArtWorkEvidence) {
    domain = 'visual-design';
  }

  const topicsText = topics.map((topic) => `${topic.label} ${topic.kind} ${topic.tag}`).join(' ');

  /* Source queries for Safebooru use exact booru tags (plus rating:safe). */
  const safebooruTagPool = [];
  const addTag = (tag) => {
    const clean = String(tag || '').trim().toLowerCase();
    if (clean && !safebooruTagPool.includes(clean)) safebooruTagPool.push(clean);
  };
  for (const { franchise } of franchiseEntries) {
    for (const tag of franchise.tags || []) addTag(tag);
  }
  for (const { character, franchise } of characterEntries) {
    if (!franchiseEntries.length) addTag(franchise.tags?.[0] || '');
    if (character.tag) addTag(character.tag);
  }
  const baseTags = [...safebooruTagPool];
  const extraTags = [];
  for (const topic of customEntries) {
    if (topic.kind === 'medium' || styleRuleByLabel(topic.label) || topic.kind === 'style') continue;
    const norm = normalizeText(topic.label);
    if (!norm || GENERIC_WORDS.has(norm)) continue;
    const tag = topic.tag && /^[a-z0-9_():.'-]+$/i.test(topic.tag) ? topic.tag.toLowerCase() : norm.replace(/\s+/g, '_');
    if (tag.length >= 3 && tag.length <= 48 && !baseTags.includes(tag) && !extraTags.includes(tag)) extraTags.push(tag);
  }

  const queries = [];
  if (domain === 'anime-art') {
    const primaryTags = [...new Set([...baseTags, ...extraTags])];
    if (primaryTags.length) {
      queries.push({
        tags: [...primaryTags, 'rating:safe'].join(' '),
        label: topics
          .filter((topic) => topic.kind === 'franchise' || topic.kind === 'character' || topic.kind === 'custom' || topic.kind === 'subject')
          .map((topic) => topic.label)
          .slice(0, 4)
          .join(' + '),
        kind: 'primary',
      });
    }
    if (extraTags.length && baseTags.length) {
      const fallbackTags = [...baseTags, 'rating:safe'].join(' ');
      if (fallbackTags !== queries[0]?.tags) {
        queries.push({ tags: fallbackTags, label: 'Series and character only', kind: 'fallback' });
      }
    }
  }

  let openverseQuery = '';
  if (topics.length) {
    const priority = { subject: 0, custom: 1, medium: 2, style: 3, franchise: 4, character: 5 };
    const explicitTopics = topics.filter((topic) => topic.inferred !== true);
    const queryTopics = explicitTopics.length ? explicitTopics : topics;
    const parts = [];
    /* Series and character names are the strongest query anchors on Openverse too;
       adding style/medium words to them usually zeroes the AND search. */
    for (const topic of queryTopics) {
      if (topic.kind !== 'franchise' && topic.kind !== 'character') continue;
      if (topic.label && !parts.some((part) => part.toLowerCase() === topic.label.toLowerCase())) parts.push(topic.label);
    }
    if (!parts.length) {
      const ordered = [...queryTopics].sort((a, b) => (priority[a.kind] ?? 9) - (priority[b.kind] ?? 9));
      for (const topic of ordered) {
        if (topic.label && !parts.some((part) => part.toLowerCase() === topic.label.toLowerCase())) parts.push(topic.label);
      }
    }
    openverseQuery = cleanLabel(parts.slice(0, 4).join(' '), 180);
  }

  const pinterestReady = Boolean(String(env.PINTEREST_ACCESS_TOKEN || '').trim());

  let source = 'none';
  let sourceLabel = 'No suitable automatic source';
  if (domain === 'anime-art' && queries.length) {
    source = 'safebooru';
    sourceLabel = 'Safebooru (safe anime, manga, game art, and fan art)';
  } else if (domain === 'visual-design' && openverseQuery) {
    source = 'openverse';
    sourceLabel = String(env.UNSPLASH_ACCESS_KEY || '').trim()
      ? 'Openverse and Unsplash (CC and licensed stock art)'
      : 'Openverse (CC-licensed images)';
  } else if (pinterestReady && openverseQuery) {
    /* When no automatic source matches, a configured Pinterest token becomes the fallback. */
    source = 'pinterest';
    sourceLabel = 'Pinterest (official API)';
  }

  const availableSources = [];
  if (domain === 'anime-art' && queries.length) {
    availableSources.push({ id: 'safebooru', label: 'Safebooru (safe fan art)' });
  }
  if (openverseQuery) {
    availableSources.push({ id: 'openverse', label: 'Openverse (CC-licensed images)' });
  }
  /* Pinterest is an explicit choice whenever a token is configured and there is a query,
     including style-only or low-confidence seeds (the relevance filter still drops weak Pins). */
  if (pinterestReady && openverseQuery) {
    availableSources.push({ id: 'pinterest', label: 'Pinterest (official API)' });
  }

  const reasons = [];
  if (domain === 'anime-art' && !queries.length && source === 'none') {
    reasons.push(
      'No series, character, or specific tag was recognized. Add a series or character chip (or a descriptive tag) to search the anime-art source.'
    );
  } else if (domain === 'unknown' && source === 'none') {
    reasons.push(
      'beast did not find an anime/game subject or visual-design topic it can search with confidence. No automatic source was used, so the grid is not filled with unrelated stock images.'
    );
  }

  return {
    topics,
    domain,
    source,
    sourceLabel,
    availableSources,
    queries,
    openverseQuery,
    image: imageHints,
    ocrText: cleanLabel(ocrText, 500),
    reasons,
    seedText,
    topicsText,
    options: {
      unsplash: Boolean(String(env.UNSPLASH_ACCESS_KEY || '').trim()),
      pinterest: pinterestReady,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Interpretation                                                      */
/* ------------------------------------------------------------------ */

function makeTopic(label, kind, confidence, { tag = '', reason = '', inferred = false } = {}) {
  return { label: cleanLabel(label), kind, confidence, tag, reason, inferred };
}

function imageSummary(image) {
  if (!image || typeof image !== 'object') return { available: false, text: 'No local image pixels were available, so this reading uses text and metadata only.' };
  const width = Math.max(0, Number(image.width) || 0);
  const height = Math.max(0, Number(image.height) || 0);
  const orientation = image.orientation || (width > height * 1.08 ? 'landscape' : height > width * 1.08 ? 'portrait' : 'square');
  const brightness = Number(image.brightness);
  const saturation = Number(image.saturation);
  const contrast = Number(image.contrast);
  const parts = [];
  if (width && height) parts.push(`${orientation} ${width} × ${height}`);
  if (image.monochrome === true) parts.push('near-monochrome palette');
  else if (Number.isFinite(saturation)) {
    if (saturation < 0.2) parts.push('muted palette');
    else if (saturation > 0.48) parts.push('vivid saturated palette');
    else parts.push('balanced colour palette');
  }
  if (Number.isFinite(brightness)) {
    if (brightness < 0.3) parts.push('dark overall');
    else if (brightness > 0.68) parts.push('light overall');
  }
  if (Number.isFinite(contrast)) parts.push(contrast > 0.46 ? 'high contrast' : 'soft contrast');
  return {
    available: true,
    width,
    height,
    orientation,
    monochrome: image.monochrome === true,
    brightness: Number.isFinite(brightness) ? brightness : null,
    saturation: Number.isFinite(saturation) ? saturation : null,
    contrast: Number.isFinite(contrast) ? contrast : null,
    text: parts.join(' · ') || 'Local palette and layout checked.',
  };
}

function paletteStyle(image, artDomain = true) {
  if (!image || typeof image !== 'object') return null;
  if (image.monochrome === true) {
    return {
      label: artDomain ? 'ink illustration' : 'monochrome palette',
      kind: 'style',
      reason: artDomain
        ? 'The local palette is near-monochrome, which suggests ink or line illustration.'
        : 'The local palette is near-monochrome.',
    };
  }
  const brightness = Number(image.brightness);
  const saturation = Number(image.saturation);
  const contrast = Number(image.contrast);
  if (Number.isFinite(saturation) && saturation > 0.5 && Number.isFinite(brightness) && brightness < 0.56) {
    return {
      label: artDomain ? 'rich colour illustration' : 'deep saturated palette',
      kind: 'style',
      reason: 'The local palette is saturated and deep.',
    };
  }
  if (Number.isFinite(brightness) && brightness > 0.68 && Number.isFinite(saturation) && saturation < 0.4) {
    return { label: 'soft pastel palette', kind: 'style', reason: 'The local palette is light with gentle colour.' };
  }
  if (Number.isFinite(contrast) && contrast > 0.56) {
    return { label: 'high-contrast composition', kind: 'style', reason: 'The local image has strong light-dark contrast.' };
  }
  return null;
}

export function interpretItem({ item, store = { items: [], collections: [], shelf: [] }, image = null, ocrText = '', env = {} } = {}) {
  const safeItem = item && typeof item === 'object' ? item : {};
  const collection = safeItem.collectionId
    ? (store.collections || []).find((entry) => entry.id === safeItem.collectionId) || null
    : null;
  const shelfContext = (store.shelf || [])
    .filter((entry) => entry && typeof entry === 'object')
    .filter((entry) => entry.collectionId && entry.collectionId === safeItem.collectionId)
    .flatMap((entry) => [entry.title, entry.subtitle])
    .filter(Boolean);
  const sourceHost = (() => {
    try {
      return safeItem.url ? new URL(safeItem.url).hostname.replace(/^www\./, '') : '';
    } catch {
      return '';
    }
  })();
  const tags = Array.isArray(safeItem.tags) ? safeItem.tags.map((tag) => cleanLabel(tag, 40)).filter(Boolean) : [];
  const textParts = [
    safeItem.title || '',
    safeItem.note || '',
    tags.join(' '),
    safeItem.source || '',
    sourceHost,
    collection ? `${collection.name} ${collection.description || ''}` : '',
    shelfContext.join(' '),
    cleanLabel(ocrText, 500),
  ];
  const allText = textParts.join(' ').trim();
  const norm = normalizeText(allText);
  const titleNorm = normalizeText([safeItem.title || '', tags.join(' '), collection?.name || ''].join(' '));
  /* Style cues come from the item itself, not from shelf/collection labels like "Ink & Anime". */
  const styleNorm = normalizeText(
    [safeItem.title || '', safeItem.note || '', tags.join(' '), safeItem.source || '', sourceHost, ocrText || ''].join(' ')
  );

  const detectedFranchises = [];
  const detectedCharacters = [];
  const cleanContext = /\b(clean(ing|er)?|laundry|detergent|stain|mold|mould|disinfect|whitening|bottle|product|shirt|toilet|surface|kitchen)\b/.test(norm);

  for (const franchise of FRANCHISES) {
    const aliasHit = (franchise.aliases || []).find((alias) => hasPhrase(norm, normalizeText(alias)));
    const charHit = (franchise.chars || []).some((character) => {
      const localFranchiseDetected = hasPhrase(norm, normalizeText(franchise.name)) || Boolean(aliasHit);
      return (character.aliases || []).some((alias) => {
        const aliasNorm = normalizeText(alias);
        if (!hasPhrase(norm, aliasNorm)) return false;
        if (character.requiresFranchise) return localFranchiseDetected;
        const words = aliasNorm.split(' ');
        return localFranchiseDetected || character.distinct || words.length >= 2;
      });
    });
    if (!aliasHit && !charHit) continue;
    if (franchise.id === 'bleach' && !charHit && cleanContext && !/\b(anime|manga|fan ?art|character|ichigo|shinigami|soul reaper)\b/.test(norm)) {
      continue;
    }
    const explicit = franchise.aliases.concat(franchise.chars.flatMap((character) => character.aliases || [])).some((alias) => hasPhrase(titleNorm, normalizeText(alias)));
    detectedFranchises.push({ franchise, explicit, ambiguousBleach: franchise.id === 'bleach' && !charHit && cleanContext });
    for (const character of franchise.chars || []) {
      const aliasHitChar = (character.aliases || []).find((alias) => {
        const aliasNorm = normalizeText(alias);
        if (!hasPhrase(norm, aliasNorm)) return false;
        if (character.requiresFranchise) return true;
        return hasPhrase(norm, normalizeText(franchise.name)) || aliasHit || character.distinct || aliasNorm.split(' ').length >= 2;
      });
      if (aliasHitChar) {
        const explicitChar = character.aliases.some((alias) => hasPhrase(titleNorm, normalizeText(alias)));
        detectedCharacters.push({ franchise, character, explicit: explicitChar, alias: aliasHitChar });
      }
    }
  }

  /* Only keep one character unless several were explicitly named (crossovers). */
  const primaryCharacters = detectedCharacters.filter((entry) => entry.explicit).slice(0, 2);
  const chosenCharacters = primaryCharacters.length ? primaryCharacters : detectedCharacters.slice(0, 1);

  const topics = [];
  const addTopic = (label, kind, confidence, opts = {}) => {
    const clean = cleanLabel(label);
    if (!clean) return;
    if (topics.some((topic) => normalizeText(topic.label) === normalizeText(clean))) return;
    topics.push(makeTopic(clean, kind, confidence, opts));
  };

  const categories = new Set();
  for (const entry of detectedFranchises) {
    categories.add(entry.franchise.category);
    addTopic(entry.franchise.name, 'franchise', entry.explicit ? 'high' : 'medium', {
      tag: entry.franchise.tags[0] || '',
      reason: entry.explicit ? `Matched “${entry.franchise.name}” in the title, tags, or shelf.` : `Matched “${entry.franchise.name}” in the note, source, or collection context.`,
    });
  }
  for (const entry of chosenCharacters) {
    addTopic(entry.character.name, 'character', entry.explicit ? 'high' : 'medium', {
      tag: entry.character.tag || '',
      reason: entry.explicit ? `Matched “${entry.alias}” in the title, tags, or shelf.` : `Matched “${entry.alias}” in the note, source, or collection context.`,
    });
  }

  const styleHits = [];
  for (const rule of STYLE_RULES) {
    if (rule.pattern.test(styleNorm)) styleHits.push(rule);
  }
  const seenStyleLabels = new Set();
  let addedExplicitStyle = false;
  for (const rule of styleHits) {
    const key = normalizeText(rule.label);
    if (seenStyleLabels.has(key)) continue;
    seenStyleLabels.add(key);
    const explicitHere = Boolean(titleNorm && rule.pattern.test(titleNorm));
    /* Promote generic "fan art" to the detected subject category. */
    let label = rule.label;
    if (rule.kind === 'medium' && /^fan art$/.test(label)) {
      if (categories.has('anime')) label = 'anime fan art';
      else if (categories.has('game')) label = 'game fan art';
    }
    addTopic(label, rule.kind, explicitHere || ['anime fan art', 'game fan art'].includes(label) ? 'high' : 'medium', {
      reason: 'Found in the title, tags, note, or collection context.',
    });
    if (rule.kind === 'style') addedExplicitStyle = true;
  }

  /* Medium inferred from the subject category. */
  const hasMedium = topics.some((topic) => topic.kind === 'medium');
  if (categories.has('anime') && !topics.some((topic) => normalizeText(topic.label) === 'anime fan art')) {
    addTopic('anime fan art', 'medium', 'high', { reason: 'Anime/manga subject detected.' });
  } else if (categories.has('game') && !topics.some((topic) => normalizeText(topic.label) === 'game fan art')) {
    addTopic('game fan art', 'medium', 'high', { reason: 'Game subject detected.' });
  } else if (!hasMedium && /\bfan ?art\b/.test(norm)) {
    addTopic('fan art', 'medium', 'medium', { reason: 'Mentioned in the title or tags.' });
  }

  const designSubject = /\b(graphic design|typography|typeface|lettering|poster|branding|logo|editorial|layout|packaging|ui|ux|web design|interface|minimalist|colou?r palette|photography|architecture|furniture|interior|fashion|print)\b/.test(styleNorm);
  const artDomain = !designSubject && (detectedFranchises.length > 0 || chosenCharacters.length > 0 || ANIME_ART_HINTS.test(norm) || styleHits.length > 0);
  const palette = paletteStyle(image, artDomain);
  if (palette && !topics.some((topic) => normalizeText(topic.label) === normalizeText(palette.label))) {
    if (palette.label !== 'ink illustration' || !addedExplicitStyle) {
      addTopic(palette.label, 'style', 'medium', { reason: palette.reason, inferred: true });
    }
  }

  /* Any remaining personal tags become editable subject chips. */
  for (const tag of tags) {
    if (topics.length >= 7) break;
    const normTag = normalizeText(tag);
    if (!normTag || normTag.length < 3) continue;
    if (topics.some((topic) => normalizeText(topic.label) === normTag || phraseFor(topic.tag || '') === normTag)) continue;
    if (styleRuleByLabel(tag) || detectedFranchises.some((entry) => entry.franchise.aliases.some((alias) => normalizeText(alias) === normTag))) continue;
    if (GENERIC_WORDS.has(normTag)) continue;
    addTopic(tag, 'custom', 'medium', { reason: 'From the item’s tags.' });
  }

  /* Title fallback when no explicit subject or style cue matched. Inferred palette
     chips alone must not hide the item title from editable topics. */
  const hasExplicitSubject = topics.some(
    (topic) => topic.inferred !== true && ['franchise', 'character', 'custom', 'subject'].includes(topic.kind)
  );
  const explicitStyleInTitle = styleHits.some((rule) => titleNorm && rule.pattern.test(titleNorm));
  if (!hasExplicitSubject && !explicitStyleInTitle) {
    const titleTokens = meaningfulTokens(safeItem.title || '');
    for (const token of titleTokens.slice(0, 3)) addTopic(token, 'custom', 'low', { reason: 'Taken from the title; not matched to a known series.' });
    if (!topics.some((topic) => topic.kind === 'custom' || topic.kind === 'subject')) {
      if (collection?.name) {
        const collectionTokens = meaningfulTokens(collection.name);
        for (const token of collectionTokens.slice(0, 2)) addTopic(token, 'custom', 'low', { reason: 'Taken from the shelf/collection name.' });
      }
      if (tags.length && !topics.some((topic) => topic.kind === 'custom')) {
        for (const tag of tags.slice(0, 3)) addTopic(tag, 'custom', 'low', { reason: 'From the item’s tags.' });
      }
    }
  }

  const plan = buildPlan({ topics, image, ocrText, env });
  const uncertainties = [];
  const alternatives = [];
  const local = imageSummary(image);

  if (detectedFranchises.some((entry) => entry.ambiguousBleach)) {
    uncertainties.push(
      '“Bleach” can also mean cleaning. It was read as the anime/manga Bleach here; remove that chip if this seed is about cleaning products.'
    );
  }
  const hasRecognizedSubject = detectedFranchises.length > 0 || chosenCharacters.length > 0;
  if (hasRecognizedSubject) {
    if (chosenCharacters.length < detectedFranchises.length && detectedFranchises.length === 1) {
      const franchise = detectedFranchises[0].franchise;
      uncertainties.push(`The series is clear, but the exact character was not named${chosenCharacters.length ? '' : ' (or recognized)'}. Add a character chip to narrow the results.`);
      for (const character of (franchise.chars || []).slice(0, 3)) {
        if (!topics.some((topic) => normalizeText(topic.label) === normalizeText(character.name))) {
          alternatives.push({ label: character.name, kind: 'character', tag: character.tag, reason: `Popular ${franchise.name} character` });
        }
      }
      if (!topics.some((topic) => normalizeText(topic.label) === normalizeText(`${franchise.name} fan art`))) {
        alternatives.push({ label: `${franchise.name} fan art`, kind: 'medium', reason: 'Keep the series broad' });
      }
    }
  } else if (styleHits.length || palette) {
    uncertainties.push('No series or character was recognized, so this reading relies on style and topic words. Edit or add a chip if the subject is wrong.');
    const altChoices = ['anime fan art', 'ink illustration', 'character design', 'graphic design'];
    for (const label of altChoices) {
      if (topics.length < 5 && !topics.some((topic) => normalizeText(topic.label) === label)) {
        alternatives.push({ label, kind: styleRuleByLabel(label)?.kind || 'subject', reason: 'Try a different direction' });
      }
    }
  } else if (!topics.length) {
    uncertainties.push('beast could not read a clear subject from the title, tags, collection, or image. Add a topic chip with the series, character, or design subject.');
  }
  if (image && palette && !addedExplicitStyle) {
    uncertainties.push('The style chip comes from local colour and contrast analysis, not from identifying the artwork itself.');
  }
  if (!ocrText) {
    uncertainties.push('OCR is not available in this browser, so visible text inside the image was not read. Title, tags, notes, source, and shelf context were used instead.');
  } else {
    uncertainties.push('OCR text was read locally from the image and added to the seed context.');
  }
  if (plan.source === 'none') uncertainties.push(plan.reasons[0] || 'No suitable automatic source matched these topics.');

  const explicitConfidence =
    detectedFranchises.some((entry) => entry.explicit) || chosenCharacters.some((entry) => entry.explicit)
      ? 'high'
      : hasRecognizedSubject || styleHits.length
        ? 'medium'
        : 'low';
  const kindOrder = { franchise: 0, character: 1, medium: 2, style: 3, subject: 4, custom: 5 };
  topics.sort((a, b) => (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9));

  return {
    topics: topics.map((topic, index) => ({ ...topic, id: `topic-${index + 1}`, removable: true })),
    facets: {
      franchises: detectedFranchises.map((entry) => entry.franchise.name),
      characters: chosenCharacters.map((entry) => entry.character.name),
      style: topics.filter((topic) => topic.kind === 'style').map((topic) => topic.label),
      medium: topics.filter((topic) => topic.kind === 'medium' || topic.kind === 'subject').map((topic) => topic.label),
      sourceContext: { collection: collection?.name || '', shelf: shelfContext, host: sourceHost },
    },
    confidence: explicitConfidence,
    domain: plan.domain,
    source: plan.source,
    sourceLabel: plan.sourceLabel,
    availableSources: plan.availableSources,
    queries: plan.queries,
    openverseQuery: plan.openverseQuery,
    options: plan.options,
    reasons: plan.reasons,
    uncertainties,
    alternatives: alternatives.slice(0, 4),
    localAnalysis: {
      available: local.available,
      text: local.text,
      ocrAvailable: Boolean(ocrText),
      ocrText: cleanLabel(ocrText, 200),
      privacy: 'Image analysis runs locally in this app. No image is uploaded; only search terms go to the external source.',
    },
    image: image && typeof image === 'object' ? image : null,
    ocrText: cleanLabel(ocrText, 500),
  };
}

/* ------------------------------------------------------------------ */
/* Relevance scoring                                                   */
/* ------------------------------------------------------------------ */

function termsForPlan(plan) {
  const terms = [];
  for (const topic of plan.topics || []) {
    const phrases = new Set([normalizeText(topic.label)]);
    if (topic.tag) phrases.add(phraseFor(topic.tag));
    const words = normalizeText(topic.label).split(' ');
    if (words.length === 2) phrases.add([...words].reverse().join(' '));
    for (const [a, b] of [['ichigo', 'kurosaki'], ['kurosaki', 'ichigo']]) {
      if (words.includes(a) && words.includes(b)) phrases.add(`${a} ${b}`);
    }
    if (topic.kind === 'character') {
      for (const word of words) {
        if (word.length >= 4 && !GENERIC_WORDS.has(word)) phrases.add(word);
      }
    }
    const kind = topic.kind;
    let weight = 18;
    if (kind === 'franchise') weight = 46;
    else if (kind === 'character') weight = 46;
    else if (kind === 'style') weight = 8;
    else if (kind === 'medium') weight = 6;
    else if (kind === 'subject') weight = 22;
    else weight = 22;
    if (words.every((word) => GENERIC_WORDS.has(word))) {
      weight = kind === 'medium' ? 4 : 6;
    }
    terms.push({
      label: topic.label,
      kind,
      weight,
      specific: ['franchise', 'character', 'custom', 'subject'].includes(kind),
      phrases: [...phrases].filter((phrase) => phrase.length >= 2),
      words: words.filter((word) => word.length >= 3),
    });
  }
  return terms;
}

export function scoreText(rawText, rawTags, plan) {
  const tagList = Array.isArray(rawTags) ? rawTags.map((tag) => String(tag || '')) : [];
  const haystack = ` ${normalizeText([rawText, ...tagList.map((tag) => tag.replace(/_/g, ' '))].join(' '))} `;
  const terms = termsForPlan(plan);
  let score = 0;
  const matched = [];
  let specificMatched = 0;
  let distinctMatched = 0;
  for (const term of terms) {
    const phraseHit = term.phrases.find((phrase) => haystack.includes(` ${phrase} `));
    /* Tags are separate words, so a multi-word concept like "graphic design" may be split across tags. */
    const wordHit =
      !phraseHit &&
      term.words.length >= 2 &&
      term.words.every((word) => haystack.includes(` ${word} `));
    if (!phraseHit && !wordHit) continue;
    score += term.weight;
    distinctMatched += 1;
    if (term.specific) specificMatched += 1;
    matched.push(term.label);
  }
  const hasSpecific = terms.some((term) => term.specific);
  if (hasSpecific && specificMatched === 0) return { score: 0, matched: [], tier: 'drop' };
  const normalized = Math.min(100, Math.round(score));
  const designDomain = plan.domain === 'visual-design';
  let tier = 'drop';
  if (designDomain) {
    if (normalized >= 54) tier = 'strong';
    else if (normalized >= 34) tier = 'related';
    else if (normalized >= 20) tier = 'broader';
    if (distinctMatched < 1 || specificMatched < 1) return { score: 0, matched: [], tier: 'drop' };
  } else {
    if (normalized >= 70) tier = 'strong';
    else if (normalized >= 45) tier = 'related';
    else if (normalized >= 28) tier = 'broader';
  }
  return { score: normalized, matched, tier };
}

export function scoreBooruPost(post, plan) {
  const tags = Array.isArray(post?.tags) ? post.tags : String(post?.tags || '').split(/\s+/).filter(Boolean);
  const rating = String(post?.rating || '').toLowerCase();
  if (rating && !['safe', 'general'].includes(rating)) return { score: 0, matched: [], tier: 'drop' };
  return scoreText('', tags, plan);
}

export function scoreOpenverseRow(row, plan) {
  const tags = Array.isArray(row?.tags) ? row.tags.map((tag) => (typeof tag === 'string' ? tag : tag?.name || '')) : [];
  const title = decodeHtml(row?.title || '');
  return scoreText(title, tags, plan);
}

export function scorePinterestPin(pin, plan) {
  const text = [pin?.title || '', pin?.description || '', pin?.alt_text || '']
    .map((value) => decodeHtml(String(value || '')))
    .join(' ');
  return scoreText(text, [], plan);
}

export function savedMatches(store, seedItem, plan, limit = 6) {
  if (!seedItem || !plan) return [];
  const collection = seedItem.collectionId
    ? (store.collections || []).find((entry) => entry.id === seedItem.collectionId) || null
    : null;
  const results = [];
  for (const other of store.items || []) {
    if (!other || other.id === seedItem.id) continue;
    const tags = Array.isArray(other.tags) ? other.tags : [];
    const scored = scoreText([other.title || '', other.note || ''].join(' '), tags, plan);
    let score = scored.score;
    let matched = [...scored.matched];
    if (other.collectionId && other.collectionId === seedItem.collectionId) score += 1;
    /* Saved items must pass a real topic threshold, not just share a collection. */
    if (score < 28 || !matched.length) continue;
    if (tags.length) {
      const extraTagHits = tags.filter(
        (tag) =>
          !matched.some((label) => normalizeText(label) === normalizeText(tag)) &&
          plan.topics.some((topic) => normalizeText(topic.label) === normalizeText(tag))
      );
      if (extraTagHits.length && score < 60) score += Math.min(6, extraTagHits.length * 3);
    }
    results.push({
      item: other,
      score: Math.min(100, score),
      matched,
      collectionName: collection && other.collectionId === collection.id ? collection.name : '',
    });
  }
  results.sort((a, b) => b.score - a.score || new Date(b.item.dateSaved || 0) - new Date(a.item.dateSaved || 0));
  return results.slice(0, limit).map(({ item, score, matched }) => ({
    id: `library:${item.id}`,
    itemId: item.id,
    provider: 'library',
    source: 'Your library',
    title: item.title || 'Untitled',
    note: item.note || '',
    image: item.image || null,
    url: item.url || '',
    tags: Array.isArray(item.tags) ? item.tags : [],
    collectionId: item.collectionId || null,
    saved: true,
    relevance: { score, matched, tier: score >= 70 ? 'strong' : score >= 45 ? 'related' : 'broader' },
    reason: matched.length ? `Matches ${matched.join(', ')}` : 'Saved with related topics',
  }));
}

export function discoveryTaxonomySummary() {
  return {
    franchises: FRANCHISES.map((entry) => entry.name),
    sources: {
      safebooru: 'Safebooru public JSON API (tag search, safe rated posts only; thumbnails proxied for 1 hour)',
      openverse: 'Openverse API (CC-licensed image search; attribution shown and stored on save)',
      unsplash: 'Optional Unsplash API when UNSPLASH_ACCESS_KEY is set',
      pinterest:
        'Optional official Pinterest API v5 when a token is saved in Settings → Pinterest or PINTEREST_ACCESS_TOKEN is set: public Pin search via /v5/search/partner/pins (closed beta) with fallback to /v5/search/pins for the token account\'s own Pins; no scraping or private endpoints',
    },
  };
}
